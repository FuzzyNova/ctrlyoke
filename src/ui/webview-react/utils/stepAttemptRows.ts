/** The rows of a `StepAttemptList`, built from the attempt index. */
import type { OutputAttemptRef } from "@root/types/OutputHistoryTypes";
import {
  formatTokenCount,
  resolveTokenTotal,
} from "@root/utils/TokenFormatting";
import { resolveDisplayedAttemptTokens } from "@root/utils/TokenUsage";
import type { StepAttemptListRow } from "../components/steps/StepAttemptList";
import { formatAttemptLabel } from "./outputUtils";
import {
  getStepAttemptStatus,
  type StepAttempt,
  type TargetAttempts,
} from "./stepAttemptIndex";

export function toAttemptRef({
  runIndex,
  attemptIndex,
}: StepAttempt): OutputAttemptRef {
  return { runIndex, attemptIndex };
}

function getAttemptTokenTotal({ cliOutput }: StepAttempt): number | undefined {
  const tokens = resolveDisplayedAttemptTokens(cliOutput);
  return resolveTokenTotal(tokens?.total, tokens?.prompt, tokens?.completion);
}

/** One attempt's row, keyed by its attempt index. */
export function toAttemptListRow(
  targetAttempts: TargetAttempts,
  attempt: StepAttempt,
  statusOptions: Parameters<typeof getStepAttemptStatus>[2]
): StepAttemptListRow {
  return {
    key: String(attempt.attemptIndex),
    label: formatAttemptLabel(attempt.attemptIndex, true),
    // A streaming attempt has no duration yet.
    durationSeconds: attempt.cliOutput.elapsed || undefined,
    tokenLabel: formatTokenCount(getAttemptTokenTotal(attempt)) || undefined,
    status: getStepAttemptStatus(targetAttempts, attempt, statusOptions),
  };
}

/**
 * The duration and tokens of several attempts together. A running attempt
 * leaves the duration unknown, and one without a token total leaves the tokens
 * unknown.
 */
export function sumAttempts(
  attempts: readonly StepAttempt[]
): Pick<StepAttemptListRow, "durationSeconds" | "tokenLabel"> {
  let seconds = 0;
  let tokens: number | undefined = 0;
  let isStreaming = false;
  for (const attempt of attempts) {
    seconds += attempt.cliOutput.elapsed || 0;
    isStreaming ||= Boolean(attempt.cliOutput.isStreaming);
    const total = getAttemptTokenTotal(attempt);
    tokens =
      tokens === undefined || total === undefined ? undefined : tokens + total;
  }
  return {
    durationSeconds: isStreaming ? undefined : seconds || undefined,
    tokenLabel: formatTokenCount(tokens) || undefined,
  };
}
