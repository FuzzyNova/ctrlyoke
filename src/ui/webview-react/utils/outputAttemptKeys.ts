import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";
import { getTargetKey } from "./outputProjection";
import type { OutputAttempt, OutputRenderRow } from "./outputRows";

/**
 * Helpers for the keys one attempt is hidden under
 * (`OutputFilterEntry.hiddenAttemptKeys`): `getAttemptRowKeyBase` without a
 * phase, or `childOutputKey` for a workflow step's child attempt. Both start
 * with the step's target key.
 */

/**
 * Whether the attempt belongs to the step. The separator keeps step `queue:1`
 * from claiming the keys of `queue:10`.
 */
export function isAttemptKeyOfTarget(
  attemptKey: string,
  targetKey: string
): boolean {
  return attemptKey.startsWith(`${targetKey}:`);
}

/**
 * The keys of hidden attempts that produced output after they were hidden. An
 * attempt of a step hidden as a whole counts from when the step was.
 */
export function getAttemptKeysWithHiddenActivity(
  attemptsByTarget: ReadonlyMap<string, readonly OutputAttempt[]>,
  hiddenAtMs: Readonly<Record<string, number>>
): string[] {
  return [...attemptsByTarget].flatMap(([targetKey, attempts]) =>
    attempts
      .filter((attempt) => {
        const hiddenAt = hiddenAtMs[attempt.key] ?? hiddenAtMs[targetKey];
        return hiddenAt !== undefined && attempt.latestTimestampMs > hiddenAt;
      })
      .map((attempt) => attempt.key)
  );
}

/**
 * Whether a row shows the hidden-activity dot. \`activityKeys\` holds the target
 * keys of hidden steps and the attempt keys from the function above. A row that
 * names its attempt answers for that attempt alone.
 */
export function hasHiddenRowActivity(
  row: OutputRenderRow,
  activityKeys: ReadonlySet<string>
): boolean {
  if (row.rowKind !== OUTPUT_ROW_KINDS.STEP_HIDDEN) return false;
  if (row.attemptKey && activityKeys.has(row.attemptKey)) return true;
  return !row.attemptLabel && activityKeys.has(getTargetKey(row.target));
}
