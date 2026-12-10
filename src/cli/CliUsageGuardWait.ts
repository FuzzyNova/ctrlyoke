import {
  EXECUTION_STATES,
  PAUSE_REASON_CODES,
  RUN_END_REASON_KINDS,
} from "../types/DashboardConstants";
import type { RunEndReason, WorkflowPauseReason } from "../types/CtrlYokeTypes";
import { USAGE_GUARD_RESUME_MARGIN_MS } from "../core/harness/shared/usage/UsageSelectionAssist";
import { waitForRetryDelay } from "../utils/RetryUtils";

const MAX_DELAY_MS = 2_147_483_647;

/** A quota-exhausted failure the CLI has been asked to wait out (`--wait-for-quota`). */
export interface QuotaWaitPending {
  /** When to resume, as epoch milliseconds. */
  resumeAt: number;
  /** The harness's own error text, for the announcement. */
  message?: string;
}

/**
 * `--wait-for-quota`: the run settled `error` on a recognized quota failure.
 * `find` returns what to wait for, or `undefined` when the run did not end on
 * a quota failure or no reset time is known (the run then ends as it always did).
 */
export interface QuotaWaitOptions {
  find(): Promise<QuotaWaitPending | undefined>;
  announce(pending: QuotaWaitPending): void;
}

/**
 * What a finished run's end reason asks `--wait-for-quota` to wait for. The
 * reset time is the one `deriveRunEndReason` chose (the stored window when it
 * reports the window exhausted, else the time in the error text), plus the
 * usage guard's resume margin. Anything else, including a quota stop with no
 * known reset time, returns `undefined` and the run ends as it always did.
 */
export function quotaWaitFromEndReason(
  endReason: RunEndReason
): QuotaWaitPending | undefined {
  if (endReason.kind !== RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED) {
    return undefined;
  }
  const resetAt =
    endReason.resumeAt !== undefined ? Date.parse(endReason.resumeAt) : NaN;
  if (Number.isNaN(resetAt)) return undefined;
  return {
    resumeAt: resetAt + USAGE_GUARD_RESUME_MARGIN_MS,
    ...(endReason.message ? { message: endReason.message } : {}),
  };
}

/**
 * Wait for automatic resumes, including subsequent ones: a usage-guard pause
 * resumes at its `resumeAt`, and, when `quota` is given, so does a run that
 * ended `error` on a quota failure. A quota wait only repeats while each new
 * reset time lies after the previous one, so a stale or past reset can never
 * spin the loop.
 */
export async function waitForUsageGuardResumes(options: {
  getState(): { status: string; pauseReason?: WorkflowPauseReason };
  resume(): Promise<void>;
  announce(reason: WorkflowPauseReason): void;
  quota?: QuotaWaitOptions;
  signal: AbortSignal;
  now?: () => number;
  sleep?: (delay: number, signal: AbortSignal) => Promise<void>;
}): Promise<void> {
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ??
    (async (delay: number, signal: AbortSignal): Promise<void> => {
      await waitForRetryDelay(delay, signal);
    });
  let lastQuotaResumeAt = Number.NEGATIVE_INFINITY;
  while (!options.signal.aborted) {
    const state = options.getState();
    const reason = state.pauseReason;
    let resumeAt: number;
    if (
      state.status === EXECUTION_STATES.PAUSED &&
      reason?.code === PAUSE_REASON_CODES.USAGE_GUARD &&
      reason.resumeAt !== undefined
    ) {
      options.announce(reason);
      resumeAt = reason.resumeAt;
    } else if (options.quota && state.status === EXECUTION_STATES.ERROR) {
      const pending = await options.quota.find();
      if (!pending || pending.resumeAt <= lastQuotaResumeAt) return;
      lastQuotaResumeAt = pending.resumeAt;
      options.quota.announce(pending);
      resumeAt = pending.resumeAt;
    } else {
      return;
    }
    while (!options.signal.aborted && resumeAt > now()) {
      await sleep(Math.min(resumeAt - now(), MAX_DELAY_MS), options.signal);
    }
    if (options.signal.aborted) return;
    await options.resume();
  }
}
