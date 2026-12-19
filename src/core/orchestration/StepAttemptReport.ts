import type { StepAttemptHistory } from "./RunOutputResolver";
import type {
  StepAttemptEndCondition,
  StepAttemptSummary,
} from "../StepAttemptSummary";

/** An end-condition verdict as `read_output` reports it. */
export interface ReadOutputEndCondition {
  outcome: StepAttemptEndCondition["outcome"];
  action: StepAttemptEndCondition["action"];
  /** The end of what the condition script printed. */
  output?: string;
}

interface ReadOutputAttemptBase {
  number: number;
  startReason?: StepAttemptSummary["startReason"];
  terminalState?: StepAttemptSummary["terminalState"];
  terminalReason?: string;
  endCondition?: ReadOutputEndCondition;
}

/** The attempt whose prompt and response a `read_output` entry returns. */
export interface ReadOutputAttempt extends ReadOutputAttemptBase {
  /** How many attempts the step has. */
  of: number;
  /** What this attempt was sent, when it was not the step's own prompt. */
  prompt?: string;
}

/** Another attempt of the step, with only the end of its reply. */
export interface ReadOutputOtherAttempt extends ReadOutputAttemptBase {
  responseTail: string;
  /** Present when `responseTail` is cut from a longer reply. */
  responseTailOmittedBytes?: number;
}

export interface ReadOutputAttemptFields {
  attempt?: ReadOutputAttempt;
  otherAttempts?: ReadOutputOtherAttempt[];
}

function attemptBase(summary: StepAttemptSummary): ReadOutputAttemptBase {
  const endCondition = summary.endCondition;
  return {
    number: summary.number,
    ...(summary.startReason ? { startReason: summary.startReason } : {}),
    ...(summary.terminalState ? { terminalState: summary.terminalState } : {}),
    ...(summary.terminalReason
      ? { terminalReason: summary.terminalReason }
      : {}),
    ...(endCondition
      ? {
          endCondition: {
            outcome: endCondition.outcome,
            action: endCondition.action,
            ...(endCondition.output
              ? { output: endCondition.output.text }
              : {}),
          },
        }
      : {}),
  };
}

/**
 * Label which attempt a `read_output` entry's response came from, and list
 * the step's other attempts. A step run once, read without an explicit
 * attempt, gets no fields, so its entry reads exactly as it always has.
 *
 * `stepPrompt` is the step's authored prompt: the selected attempt's own
 * prompt is reported only when it differs (a retry or resume prompt).
 */
export function buildReadOutputAttemptFields(
  history: StepAttemptHistory | undefined,
  stepPrompt: string | undefined,
  explicitAttempt: boolean
): ReadOutputAttemptFields {
  const selected = history?.selected;
  if (!history || !selected) return {};
  if (history.attempts.length < 2 && !explicitAttempt) return {};
  const attemptPrompt = selected.summary.prompt;
  const others = history.attempts.filter(
    (summary) => summary !== selected.summary
  );
  return {
    attempt: {
      ...attemptBase(selected.summary),
      of: history.attempts.length,
      ...(attemptPrompt && attemptPrompt !== stepPrompt
        ? { prompt: attemptPrompt }
        : {}),
    },
    ...(others.length > 0
      ? {
          otherAttempts: others.map((summary) => ({
            ...attemptBase(summary),
            responseTail: summary.responseTail.text,
            ...(summary.responseTail.omitted
              ? {
                  responseTailOmittedBytes:
                    summary.responseTail.omittedBytes ?? 0,
                }
              : {}),
          })),
        }
      : {}),
  };
}
