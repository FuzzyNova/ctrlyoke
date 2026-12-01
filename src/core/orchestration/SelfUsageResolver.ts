import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import type { WorkflowStep } from "../../types/CtrlYokeTypes";
import type { TokenStats } from "../../types/WebviewMessageTypes";
import type { LiveUsageEntry } from "../../utils/LiveUsageFile";
import {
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
          contextWindow: {
            usedTokens: live.contextWindow.usedTokens,
            size: live.contextWindow.size,
            percentUsed:
              live.contextWindow.size > 0
                ? Math.round(
                    (live.contextWindow.usedTokens / live.contextWindow.size) *
                      1000
                  ) / 10
                : 0,
          },
        }
      : {}),
    ...(live.tokens ? { tokens: live.tokens } : {}),
    ...(live.compactionCount !== undefined
      ? { compactionCount: live.compactionCount }
      : {}),
    asOf: live.asOf,
  };
}
