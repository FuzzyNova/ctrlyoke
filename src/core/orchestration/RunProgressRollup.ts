import * as fs from "fs/promises";
import {
  isSubWorkflowStep,
  type StepLifecycleRuntime,
  type SubWorkflowRuntimeMetadata,
  WorkflowStep,
  type WorkingFile,
} from "../../types/CtrlYokeTypes";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import {
  LIVE_USAGE_READ_STATUS,
  queueLiveUsageKey,
  readLiveUsageFile,
  type LiveUsageEntry,
} from "../../utils/LiveUsageFile";
import { STEP_TYPES } from "../../types/DashboardConstants";
import {
  childRunAddressOf,
  latestChildPass,
} from "../../utils/ChildRunIdentity";
import { ChildRunStore } from "./ChildRunStore";
import * as WorkflowPaths from "../../utils/WorkflowPaths";

/**
 * Rollups of "what is this step or sub-workflow doing, and is it alive?",
 * shared by `ctrlyoke status` (through `GlobalWorkflowStatusService`) and
 * `ctrlyoke history steps`. Read-only and advisory: every read failure leaves
 * the field out rather than failing the caller.
 */

/** Reported for `harness`/`model` when a child's steps ran on different values. */
export const MIXED_ROLLUP_VALUE = "mixed";

/** Which steps of a child run a rollup summarizes; see {@link ChildRunRollupInput.scope}. */
export const CHILD_ROLLUP_SCOPES = {
  RUNNING: "running",
  STARTED: "started",
} as const;
export type ChildRollupScope =
  (typeof CHILD_ROLLUP_SCOPES)[keyof typeof CHILD_ROLLUP_SCOPES];

/** What a running step or a (sub-workflow) run has been doing. */
export interface RunProgress {
  /** One value, `"mixed"` when the steps differ, or null when none is known. */
  harness: string | null;
  model: string | null;
  /** Seconds since the step started, or its recorded duration once finished. */
  elapsedSeconds: number | null;
  /** Attempts of the child run (latest attempt number); absent for plain steps. */
  attempts?: number;
  /** Total tokens: completed attempts plus the running step's live reading. */
  tokens?: number;
  /** Epoch ms of the last sign of output; see {@link readRunActivity}. */
  lastOutputAt?: number;
  /** Whole seconds between `lastOutputAt` and now. */
  lastOutputAgoSeconds?: number;
}

/** The distinct values of `values`: one, `"mixed"`, or null when there is none. */
export function commonOrMixed(
  values: Iterable<string | undefined>
): string | null {
  const distinct = new Set<string>();
  for (const value of values) if (value) distinct.add(value);
  if (distinct.size === 0) return null;
  return distinct.size === 1 ? [...distinct][0] : MIXED_ROLLUP_VALUE;
}

/** The harness and model a step recorded when it ran (never a sub-workflow's). */
export function recordedHarnessModel(step: WorkflowStep): {
  harness?: string;
  model?: string;
} {
  return isSubWorkflowStep(step) ? {} : (step._runtime ?? {});
}

/** A step that has started and not settled. */
export function isStepRunning(step: Pick<WorkflowStep, "_runtime">): boolean {
  const runtime = step._runtime;
  return (
    runtime?.startedAt !== undefined &&
    runtime.completedAt === undefined &&
    runtime.terminalStatus === undefined
  );
}

/** Seconds since `startedAt`, or the recorded duration of a settled step. */
export function elapsedSecondsOf(
  runtime:
    | Pick<StepLifecycleRuntime, "startedAt" | "completedAt" | "elapsed">
    | undefined,
  now: number
): number | null {
  if (!runtime) return null;
  if (
    runtime.completedAt !== undefined &&
    runtime.elapsed !== undefined &&
    Number.isFinite(runtime.elapsed) &&
    runtime.elapsed >= 0
  ) {
    return runtime.elapsed;
  }
  if (runtime.startedAt === undefined) return null;
  const end = runtime.completedAt ?? now;
  return Math.max(0, (end - runtime.startedAt) / 1000);
}

/** The tokens a live reading reports (`total`, else prompt plus completion). */
export function liveEntryTokens(entry: LiveUsageEntry): number | undefined {
  const tokens = entry.tokens;
  if (!tokens) return undefined;
  return tokens.total ?? tokens.prompt + tokens.completion;
}

/** What a run's directory says about recent activity. */
export interface RunActivity {
  liveUsage: Readonly<Record<string, LiveUsageEntry>>;
  /** `events.jsonl` modification time (epoch ms), when the file exists. */
  eventsMtimeMs?: number;
}

/**
 * Reads the two cheap liveness signals of one run: `live-usage.json` (small,
 * rewritten throttled while an attempt streams) and the `events.jsonl` mtime.
 *
 * `lastOutputAt` is the newer of the two. The timeline's mtime is one `stat`
 * and moves whenever output events are appended, so it is the cheapest
 * reliable "something happened" signal without parsing a multi-MB tail; the
 * live reading covers output the recorder has not flushed yet. A lane (child
 * run) has its own timeline, so its mtime is lane-specific; the members of
 * one run's parallel group share a timeline, so for them it is run-wide.
 */
export async function readRunActivity(
  workspaceRoot: string,
  address: RunAddress
): Promise<RunActivity> {
  const [live, events] = await Promise.all([
    readLiveUsageFile(
      WorkflowPaths.runAddressLiveUsagePath(workspaceRoot, address)
    ),
    fs
      .stat(WorkflowPaths.runAddressEventsPath(workspaceRoot, address))
      .catch(() => undefined),
  ]);
  return {
    liveUsage: live.status === LIVE_USAGE_READ_STATUS.OK ? live.file.steps : {},
    ...(events ? { eventsMtimeMs: Math.floor(events.mtimeMs) } : {}),
  };
}

/** `lastOutputAt`/`lastOutputAgoSeconds` for the given live keys, or `{}`. */
export function lastOutputOf(
  activity: RunActivity,
  liveKeys: Iterable<string>,
  now: number
): Pick<RunProgress, "lastOutputAt" | "lastOutputAgoSeconds"> {
  const times: number[] = [];
  if (activity.eventsMtimeMs !== undefined) {
    times.push(activity.eventsMtimeMs);
  }
  for (const key of liveKeys) {
    const entry = activity.liveUsage[key];
    if (entry) times.push(entry.asOf);
  }
  if (times.length === 0) return {};
  const lastOutputAt = Math.max(...times);
  return {
    lastOutputAt,
    lastOutputAgoSeconds: Math.max(0, Math.floor((now - lastOutputAt) / 1000)),
  };
}

/** What a rollup reads of the parent step that launched a child run. */
export type WrapperRuntime = Pick<
  StepLifecycleRuntime,
  "startedAt" | "completedAt" | "elapsed"
>;

export interface ChildRunRollupInput {
  workspaceRoot: string;
  /** The child run's address. */
  address: RunAddress;
  /** The child's run view (steps with runtimes; `_runtime.tokenTotals`). */
  file: Pick<WorkingFile, "steps" | "finalStep" | "_runtime">;
  /** The parent's step that launched the child: its start and duration. */
  wrapperRuntime?: WrapperRuntime;
  /** The latest child attempt number. */
  attempt?: number;
  /**
   * `running` summarizes the child's in-flight steps (a lane that is running
   * now); `started` summarizes every step that has started (a finished or
   * stopped child, for `history steps`).
   */
  scope: ChildRollupScope;
  /** Whether to read the child's activity for `lastOutputAt` (status only). */
  includeLastOutput?: boolean;
  now: number;
}

/**
 * Rolls a child run up into one progress record. Harness and model come from
 * the in-scope steps' recorded runtimes (`"mixed"` when they differ). Tokens
 * are the child's run-level total (settled attempts) plus the live reading of
 * each step still running, so a finished child reports only its total.
 */
export async function rollupChildRunProgress(
  input: ChildRunRollupInput
): Promise<RunProgress> {
  const { file, now } = input;
  const steps = [
    ...(file.steps ?? []),
    ...(file.finalStep ? [file.finalStep] : []),
  ];
  const running = steps.filter(isStepRunning);
  const inScope =
    input.scope === CHILD_ROLLUP_SCOPES.RUNNING
      ? running
      : steps.filter(
          (step) => recordedHarnessModel(step).harness !== undefined
        );
  const needsActivity = input.includeLastOutput === true || running.length > 0;
  const activity = needsActivity
    ? await readRunActivity(input.workspaceRoot, input.address)
    : undefined;
  const runningKeys = running.flatMap((step) =>
    step._runtime?.stepId ? [queueLiveUsageKey(step._runtime.stepId)] : []
  );
  const settledTokens = file._runtime?.tokenTotals?.total;
  const liveTokens = runningKeys.flatMap((key) => {
    const entry = activity?.liveUsage[key];
    const tokens = entry ? liveEntryTokens(entry) : undefined;
    return tokens === undefined ? [] : [tokens];
  });
  const tokens =
    settledTokens === undefined && liveTokens.length === 0
      ? undefined
      : (settledTokens ?? 0) + liveTokens.reduce((sum, n) => sum + n, 0);
  return {
    harness: commonOrMixed(
      inScope.map((step) => recordedHarnessModel(step).harness)
    ),
    model: commonOrMixed(
      inScope.map((step) => recordedHarnessModel(step).model)
    ),
    elapsedSeconds: elapsedSecondsOf(input.wrapperRuntime, now),
    ...(input.attempt !== undefined ? { attempts: input.attempt } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(input.includeLastOutput && activity
      ? lastOutputOf(activity, runningKeys, now)
      : {}),
  };
}

/** A parent step's sub-workflow link, as a run file records it. */
export interface SubWorkflowStepRecord {
  type?: string;
  _runtime?: WrapperRuntime &
    Pick<SubWorkflowRuntimeMetadata, "stepId" | "childRun" | "childRunsByPass">;
}

/**
 * The rollup of a sub-workflow step's latest child attempt (a final-step
 * slot's latest pass), or `undefined` when the step launched no readable
 * child. Used by `history steps`, which shows the child's steps as one row.
 */
export async function rollupSubWorkflowStep(input: {
  workspaceRoot: string;
  /** The run (root or child) holding the step. */
  parent: RunAddress;
  step: SubWorkflowStepRecord;
  now: number;
}): Promise<RunProgress | undefined> {
  const { step, parent } = input;
  if (step.type !== STEP_TYPES.WORKFLOW) return undefined;
  const pass = step._runtime?.childRun
    ? undefined
    : latestChildPass(step._runtime);
  const address = childRunAddressOf(step._runtime, parent, pass);
  if (!address) return undefined;
  try {
    const file = await ChildRunStore.readRunFileForDisplay(
      input.workspaceRoot,
      address
    );
    return await rollupChildRunProgress({
      workspaceRoot: input.workspaceRoot,
      address,
      file,
      wrapperRuntime: step._runtime,
      attempt: address.child?.[address.child.length - 1].attempt,
      scope: CHILD_ROLLUP_SCOPES.STARTED,
      now: input.now,
    });
  } catch {
    // The child may be gone or unreadable; the row keeps its plain values.
    return undefined;
  }
}
