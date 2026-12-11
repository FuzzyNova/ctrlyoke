import {
  EXECUTION_STATES,
  PAUSE_REASON_CODES,
} from "../types/DashboardConstants";
import type { WorkflowPauseReason } from "../types/CtrlYokeTypes";
import { waitForRetryDelay } from "../utils/RetryUtils";

const MAX_DELAY_MS = 2_147_483_647;

/**
 * Wait for automatic resumes, including subsequent pauses. A `--wait-for-quota`
 * pause carries the usage-guard code, so this one loop serves both.
 */
export async function waitForUsageGuardResumes(options: {
  getState(): { status: string; pauseReason?: WorkflowPauseReason };
  resume(): Promise<void>;
  announce(reason: WorkflowPauseReason): void;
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
  while (!options.signal.aborted) {
    const state = options.getState();
    const reason = state.pauseReason;
    if (
      state.status !== EXECUTION_STATES.PAUSED ||
      reason?.code !== PAUSE_REASON_CODES.USAGE_GUARD ||
      reason.resumeAt === undefined
    )
      return;
    options.announce(reason);
    while (!options.signal.aborted && reason.resumeAt > now()) {
      await sleep(
        Math.min(reason.resumeAt - now(), MAX_DELAY_MS),
        options.signal
      );
    }
    if (options.signal.aborted) return;
    await options.resume();
  }
}
