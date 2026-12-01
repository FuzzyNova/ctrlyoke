import {
  FINAL_STEP_PHASES,
  IN_FLIGHT_EXECUTION_STATES,
  STEP_STATUS,
  type ExecutionState,
  type StepStatus,
} from "../../types/DashboardConstants";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import {
  getFinalStepPassCount,
  isPromptStep,
  type FinalStepRuntimeState,
  type WorkflowStep,
} from "../../types/CtrlYokeTypes";
import type { TokenStats } from "../../types/WebviewMessageTypes";
import {
  finalPassLiveUsageKey,
  queueLiveUsageKey,
  type LiveUsageEntry,
} from "../../utils/LiveUsageFile";
import {
  projectContextWindow,
  projectResolvedAttemptUsage,
  type AttemptUsageProjection,
} from "./AttemptUsageProjection";
import type { ResolvedRunAttemptValue } from "./RunOutputResolver";

const FINAL_TARGET_PATTERN = /^final:([1-9]\d*)$/;

/** A calling step's address inside the attached run. */
export interface SelfStepAddress {
  /** What `self.step` reports: the 1-based queue index, or `final:<pass>`. */
  step: number | string;
  /** The timeline target of the step's attempts. */
  target: OutputExecutionTarget;
  /** The key of the step's entry in `live-usage.json` (the env value). */
  liveKey: string;
}

/** `workflow_status.self`: the calling step's own usage. */
export interface SelfUsage {
  step: number | string;
  contextWindow?: AttemptUsageProjection["contextWindow"];
  tokens?: TokenStats;
  compactionCount?: number;
  /** Epoch ms of the reading; absent when a recorded attempt carries none. */
  asOf?: number;
}

/**
 * Maps `CTRLYOKE_STEP_TARGET` (a queue `stepId`, or `final:<passNumber>`) to
 * the caller's step in the attached run. `undefined` when the env is unset or
 * names nothing in this run, which includes a pass the run has not reached.
 */
export function resolveSelfStepAddress(
  stepTarget: string | undefined,
  steps: readonly WorkflowStep[],
  finalPassCount: number
): SelfStepAddress | undefined {
  const target = stepTarget?.trim();
  if (!target) {
    return undefined;
  }
  const finalMatch = FINAL_TARGET_PATTERN.exec(target);
  if (finalMatch) {
    const passNumber = Number(finalMatch[1]);
    return passNumber <= finalPassCount
      ? {
          step: target,
          target: {
            kind: FINAL_STEP_PHASES.FINAL_STEP,
            loopIndex: passNumber - 1,
          },
          liveKey: target,
        }
      : undefined;
  }
  const index = steps.findIndex((step) => step._runtime?.stepId === target);
  return index < 0
    ? undefined
    : {
        step: index + 1,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index },
        liveKey: target,
      };
}

/**
 * The live keys (queue `stepId`, or `final:<pass>`) of the prompt targets that
 * are running now. `stepStatuses` is the status list `workflow_status` already
 * derives for `steps`; a final pass runs only while the run is in flight.
 */
export function collectRunningPromptTargets(
  steps: readonly WorkflowStep[],
  stepStatuses: readonly StepStatus[],
  finalStep: FinalStepRuntimeState | undefined,
  executionState: ExecutionState | undefined
): ReadonlySet<string> {
  const running = new Set<string>();
  steps.forEach((step, index) => {
    const stepId = step._runtime?.stepId;
    if (
      stepId &&
      isPromptStep(step) &&
      stepStatuses[index] === STEP_STATUS.RUNNING
    ) {
      running.add(queueLiveUsageKey(stepId));
    }
  });
  if (
    executionState !== undefined &&
    IN_FLIGHT_EXECUTION_STATES.has(executionState) &&
    finalStep?.phase === FINAL_STEP_PHASES.FINAL_STEP
  ) {
    running.add(finalPassLiveUsageKey(getFinalStepPassCount(finalStep)));
  }
  return running;
}

/**
 * Identifies the calling step. A step continued in a reused terminal keeps the
 * `CTRLYOKE_STEP_TARGET` of the step that opened it, so the env target is
 * believed only while it is running. Otherwise the caller is the one running
 * prompt target, which is unambiguous because a reused terminal is never a
 * parallel member. With zero or several running targets the caller is unknown,
 * and `undefined` beats reporting a finished step as the caller. An unset env
 * means the caller is not a ctrlyoke step, so it stays `undefined`.
 */
export function resolveCallingStepAddress(
  stepTarget: string | undefined,
  steps: readonly WorkflowStep[],
  finalPassCount: number,
  runningTargets: ReadonlySet<string>
): SelfStepAddress | undefined {
  if (!stepTarget?.trim()) {
    return undefined;
  }
  const fromEnv = resolveSelfStepAddress(stepTarget, steps, finalPassCount);
  if (fromEnv && runningTargets.has(fromEnv.liveKey)) {
    return fromEnv;
  }
  if (runningTargets.size !== 1) {
    return undefined;
  }
  const [only] = runningTargets;
  return resolveSelfStepAddress(only, steps, finalPassCount);
}

/**
 * The live reading wins while the attempt runs. Once the attempt settles the
 * timeline holds an attempt with the same or a later index, and that recorded
 * attempt wins, so it carries final tokens and any follow-up context reading.
 */
export function selectSelfUsage(
  address: SelfStepAddress,
  live: LiveUsageEntry | undefined,
  recorded: ResolvedRunAttemptValue | undefined
): SelfUsage | undefined {
  const recordedUsage = projectResolvedAttemptUsage(recorded);
  if (
    recorded &&
    recordedUsage &&
    (!live || recorded.attemptIndex >= live.attemptIndex)
  ) {
    return {
      step: address.step,
      ...(recordedUsage.contextWindow
        ? { contextWindow: recordedUsage.contextWindow }
        : {}),
      tokens: recordedUsage.tokens,
      ...(recordedUsage.compactionCount !== undefined
        ? { compactionCount: recordedUsage.compactionCount }
        : {}),
      ...(recorded.output?.timestampMs !== undefined
        ? { asOf: recorded.output.timestampMs }
        : {}),
    };
  }
  if (!live) {
    return undefined;
  }
  return {
    step: address.step,
    ...(live.contextWindow
      ? {
          contextWindow: projectContextWindow(
            live.contextWindow.usedTokens,
            live.contextWindow.size
          ),
        }
      : {}),
    ...(live.tokens ? { tokens: live.tokens } : {}),
    ...(live.compactionCount !== undefined
      ? { compactionCount: live.compactionCount }
      : {}),
    asOf: live.asOf,
  };
}
