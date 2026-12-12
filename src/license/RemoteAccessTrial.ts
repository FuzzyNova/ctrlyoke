/**
 * The remote-access Evaluation Trial (LICENSE §2(d)): its length, the key its
 * start time is stored under, and the days-left arithmetic every surface shows.
 *
 * Free of Node built-ins: the dashboard imports it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const REMOTE_ACCESS_TRIAL_DAYS = 14;
export const REMOTE_ACCESS_TRIAL_MS = REMOTE_ACCESS_TRIAL_DAYS * DAY_MS;
export const REMOTE_ACCESS_TRIAL_START_KEY =
  "ctrlyoke.remoteAccessTrialStartedAt";

/** Whole days left in a trial (rounded up), or null when it has ended or none exists. */
export function remoteAccessTrialDaysLeft(
  trialEndsAt: number | null,
  now: number
): number | null {
  if (trialEndsAt === null || trialEndsAt <= now) return null;
  return Math.ceil((trialEndsAt - now) / DAY_MS);
}
