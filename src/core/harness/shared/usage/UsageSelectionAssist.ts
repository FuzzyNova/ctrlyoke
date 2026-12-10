import type {
  WorkflowPauseReason,
  WorkflowUsageGuard,
} from "../../../../types/CtrlYokeTypes";
import {
  HARNESS_INFO,
  HARNESS_QUOTA_SOURCES,
  PAUSE_REASON_CODES,
  type HarnessId,
} from "../../../../types/DashboardConstants";
import type {
  HarnessQuotaSnapshot,
  HarnessUsageSnapshot,
  HarnessUsageWindow,
} from "../../../../types/UsageTypes";
import {
  isHarnessQuotaStale,
  isHarnessUsageWindowStale,
} from "../../../../types/UsageTypes";
import { formatFutureTime } from "../../../../utils/TimeUtils";

export interface QueuedHarnessAttempt {
  harnessId: HarnessId;
}

export interface UsageSelectionAssistInput {
  usageTrackingEnabled?: boolean;
  /** Remaining AI attempts, used for context only and never quota math. */
  queuedAttempts: readonly QueuedHarnessAttempt[];
  snapshots: readonly HarnessUsageSnapshot[];
  warningPercentUsed: number;
  now?: number;
}

export interface UsageSelectionWarning {
  triggeringHarnessId: HarnessId;
  triggeringWindow: HarnessUsageWindow;
  message: string;
}

/** Whether a provider quota was fetched and is not past its staleness window. */
export function isProviderQuotaFresh(
  quota: HarnessQuotaSnapshot,
  now: number
): boolean {
  return (
    quota.source !== HARNESS_QUOTA_SOURCES.UNAVAILABLE &&
    quota.fetchedAt !== undefined &&
    !isHarnessQuotaStale(quota, now)
  );
}

function normalizeThreshold(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 80;
}

/** Select the highest fresh window meeting the normalized threshold. */
export function findQuotaWindowAtThreshold(
  quota: HarnessQuotaSnapshot,
  threshold: number,
  now: number
): HarnessUsageWindow | undefined {
  if (!isProviderQuotaFresh(quota, now)) return undefined;
  const normalized = normalizeThreshold(threshold);
  let highest: HarnessUsageWindow | undefined;
  for (const window of quota.windows) {
    if (
      window.percentUsed !== undefined &&
      !isHarnessUsageWindowStale(quota, window, now) &&
      window.percentUsed >= normalized &&
      (!highest ||
        window.percentUsed > (highest.percentUsed ?? Number.NEGATIVE_INFINITY))
    ) {
      highest = window;
    }
  }
  return highest;
}

/** How long after a window's reset the usage guard resumes a paused run. */
export const USAGE_GUARD_RESUME_MARGIN_MS = 60_000;

/**
 * The pause reason the usage guard records when `window` of `harnessId` is at
 * or over the guard's threshold. `resumeAt` is set only when the window
 * reports its reset time and the guard resumes at reset. The message names an
 * absolute reset time because it is persisted and read later.
 */
export function buildUsageGuardPauseReason(
  harnessId: HarnessId,
  window: HarnessUsageWindow,
  guard: WorkflowUsageGuard
): WorkflowPauseReason {
  const percentUsed = window.percentUsed ?? 100;
  const resumeAt =
    window.resetAt !== undefined && guard.resumeAtReset !== false
      ? window.resetAt + USAGE_GUARD_RESUME_MARGIN_MS
      : undefined;
  const harnessName = HARNESS_INFO[harnessId].name;
  const usage = `${harnessName}'s ${window.label} window is ${percentUsed}% used (pause threshold ${guard.pauseAtPercentUsed}%)`;
  const message =
    window.resetAt === undefined
      ? `Paused by the usage guard: ${usage}. The window reports no reset time, so the run won't resume on its own.`
      : `Paused by the usage guard: ${usage}. It resets at ${formatAbsoluteTime(window.resetAt)}.`;
  return {
    code: PAUSE_REASON_CODES.USAGE_GUARD,
    harnessId,
    windowLabel: window.label,
    percentUsed,
    threshold: guard.pauseAtPercentUsed,
    ...(window.resetAt !== undefined ? { resetAt: window.resetAt } : {}),
    ...(resumeAt !== undefined ? { resumeAt } : {}),
    message,
  };
}

/** The label a quota-error pause gives the window, in place of a measured one. */
export const QUOTA_WAIT_WINDOW_LABEL = "usage limit";

/**
 * The pause reason for a step that failed on `harnessId`'s own usage-limit
 * error under `--wait-for-quota`. It reuses the usage-guard code: the persisted
 * `pauseReason.code` is a closed enum, so a new value would break older
 * readers of a run file. The window is full by definition (100% of a 100%
 * threshold), and the run resumes `USAGE_GUARD_RESUME_MARGIN_MS` after
 * `resetAt`, as a usage-guard pause does.
 */
export function buildQuotaWaitPauseReason(
  harnessId: HarnessId,
  resetAt: number,
  errorText: string
): WorkflowPauseReason {
  const detail = errorText.trim().split(/\r?\n/)[0];
  return {
    code: PAUSE_REASON_CODES.USAGE_GUARD,
    harnessId,
    windowLabel: QUOTA_WAIT_WINDOW_LABEL,
    percentUsed: 100,
    threshold: 100,
    resetAt,
    resumeAt: resetAt + USAGE_GUARD_RESUME_MARGIN_MS,
    message: `Paused: ${HARNESS_INFO[harnessId].name} reached its usage limit${detail ? ` ("${detail}")` : ""}. The limit resets at ${formatAbsoluteTime(resetAt)}, and the failed step runs again then.`,
  };
}

function formatAbsoluteTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatResetTime(resetAt: number | undefined, now: number): string {
  return resetAt === undefined
    ? "an unknown time"
    : formatFutureTime(resetAt, now);
}

/**
 * Decide whether a cached provider quota should produce a pre-launch warning.
 * This function is intentionally synchronous: it never refreshes providers or
 * reads the filesystem, and it never turns queue length into a quota estimate.
 */
export function buildUsageSelectionWarning(
  input: UsageSelectionAssistInput
): UsageSelectionWarning | undefined {
  if (
    input.usageTrackingEnabled === false ||
    input.queuedAttempts.length === 0
  ) {
    return undefined;
  }

  const now = input.now ?? Date.now();
  const threshold = normalizeThreshold(input.warningPercentUsed);
  const queuedHarnesses = new Set(
    input.queuedAttempts.map((attempt) => attempt.harnessId)
  );

  let trigger: { harnessId: HarnessId; window: HarnessUsageWindow } | undefined;
  for (const snapshot of input.snapshots) {
    if (!queuedHarnesses.has(snapshot.harnessId)) continue;
    const window = findQuotaWindowAtThreshold(snapshot.quota, threshold, now);
    if (
      window &&
      (!trigger ||
        (window.percentUsed ?? Number.NEGATIVE_INFINITY) >
          (trigger.window.percentUsed ?? Number.NEGATIVE_INFINITY))
    ) {
      trigger = { harnessId: snapshot.harnessId, window };
    }
  }

  if (!trigger) return undefined;

  const triggeringHarnessName = HARNESS_INFO[trigger.harnessId].name;
  const queueContext = `${input.queuedAttempts.length} remaining AI attempt${input.queuedAttempts.length === 1 ? "" : "s"} queued`;
  const message = `Quota warning: ${queueContext}. ${triggeringHarnessName}'s ${trigger.window.label} window is ${trigger.window.percentUsed}% used and resets at ${formatResetTime(trigger.window.resetAt, now)}.`;

  return {
    triggeringHarnessId: trigger.harnessId,
    triggeringWindow: { ...trigger.window },
    message,
  };
}
