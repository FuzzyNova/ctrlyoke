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

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The longest usage window any supported harness is known to have (Codex and
 * Claude Code both meter a weekly window). A `--wait-for-quota` reset further
 * ahead than this plus `QUOTA_WAIT_WINDOW_MARGIN_MS` is not a real window.
 */
export const QUOTA_WAIT_LONGEST_WINDOW_MS = 7 * DAY_MS;
/** Slack on top of the longest window: clock skew and a reset quoted in whole hours. */
export const QUOTA_WAIT_WINDOW_MARGIN_MS = DAY_MS;
/**
 * A date-less reset ("resets 7pm") read a moment after it passed rolls over to
 * the same time tomorrow. A second pause whose reset sits this far after the
 * previous pause's reset, within `QUOTA_WAIT_ROLLOVER_TOLERANCE_MS`, is that
 * rollover rather than a new window.
 */
export const QUOTA_WAIT_ROLLOVER_MS = DAY_MS;
/** How close to a whole day after the previous reset counts as a rollover. */
export const QUOTA_WAIT_ROLLOVER_TOLERANCE_MS = HOUR_MS;

/**
 * Whether `--wait-for-quota` may pause until `resetAt`. The shared classifier
 * (`HarnessQuotaErrorClassifier`, also used by `history runs`) resolves a
 * date-less time already past to tomorrow and a year-less date already past to
 * next year, which is right for reporting but would make a provider that still
 * refuses a moment after its reset pause the run for a day, and a stale dated
 * message for a year. So a pause is refused, and the run ends `error` as it
 * would without the flag, when the reset is further ahead than the longest
 * known window plus a margin (this also covers every year rollover), or when
 * this run already paused for the same harness and the new reset is about a
 * day after that pause's reset. A genuine 5-hour or weekly window passes both.
 */
export function isPlausibleQuotaWaitReset(
  resetAt: number,
  now: number,
  previousResetAt: number | undefined
): boolean {
  if (
    resetAt - now >
    QUOTA_WAIT_LONGEST_WINDOW_MS + QUOTA_WAIT_WINDOW_MARGIN_MS
  ) {
    return false;
  }
  return (
    previousResetAt === undefined ||
    Math.abs(resetAt - previousResetAt - QUOTA_WAIT_ROLLOVER_MS) >
      QUOTA_WAIT_ROLLOVER_TOLERANCE_MS
  );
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
