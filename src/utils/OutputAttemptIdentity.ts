import type {
  OptionalOutputAttempt,
  OrderedCliHistoryEntry,
  OutputActivityEntry,
  OutputExecutionTarget,
} from "../types/OutputHistoryTypes";
import type { CliEvent } from "../types/CliOutputTypes";
import {
  EXECUTION_PHASES,
  FINAL_STEP_PHASES,
  OUTPUT_ACTIVITY_KINDS,
  type ExecutionPhase,
} from "../types/DashboardConstants";
import { normalizeCliEventsWithSource } from "./CliEventNormalizer";

/** Logical identity shared by live overlays and persisted-history projection. */
export interface CliEntryIdentity {
  target: OutputExecutionTarget;
  runIndex: number;
  attemptIndex: number;
  phase?: ExecutionPhase;
}

export function getCliEntryIdentity(
  entry: OrderedCliHistoryEntry
): CliEntryIdentity {
  return {
    target: entry.target,
    runIndex: entry.runIndex ?? entry.cliOutput.runIndex ?? 0,
    attemptIndex: entry.attemptIndex,
    phase: entry.phase,
  };
}

/**
 * The attempt a status names, as a value to spread onto a copy of it: both
 * indices or neither, never a defaulted 0.
 */
export function pickOutputAttempt(source: {
  runIndex?: number;
  attemptIndex?: number;
}): OptionalOutputAttempt {
  return source.runIndex === undefined || source.attemptIndex === undefined
    ? {}
    : { runIndex: source.runIndex, attemptIndex: source.attemptIndex };
}

/** Whether `source` names `attempt`. An unknown attempt matches nothing. */
export function isSameOutputAttempt(
  source: { runIndex?: number; attemptIndex?: number },
  attempt: OptionalOutputAttempt
): boolean {
  return (
    attempt.runIndex !== undefined &&
    source.runIndex === attempt.runIndex &&
    source.attemptIndex === attempt.attemptIndex
  );
}

export function executionTargetKey(target: OutputExecutionTarget): string {
  const targetIndex =
    target.kind === FINAL_STEP_PHASES.QUEUE
      ? target.stepIndex
      : target.loopIndex;
  return `${target.kind}:${targetIndex}`;
}

export function cliEntryIdentityKey(identity: CliEntryIdentity): string {
  return `${executionTargetKey(identity.target)}:${identity.runIndex}:${identity.attemptIndex}:${identity.phase ?? EXECUTION_PHASES.PROMPT}`;
}

export function activityIdentityKey(entry: OutputActivityEntry): string {
  // Must match `cliEntryIdentityKey`'s format exactly: `aggregateByIdentity` is
  // keyed by the latter and looked up by the former, so a diverging format
  // silently orphans every activity's aggregate lookup.
  // A status about no attempt keys like the first one. Row keys add the kind
  // and sequence, so it cannot collide with that attempt's own rows.
  return cliEntryIdentityKey({
    ...entry,
    runIndex: entry.runIndex ?? 0,
    attemptIndex: entry.attemptIndex ?? 0,
  });
}

/**
 * Normalized structured events, grouped under the activity slice that *started*
 * each operation.
 *
 * A slice is one streamed batch, not one logical operation: the harness emits a
 * tool call's INITIATED event in one batch and its COMPLETED/toolResult
 * counterpart in a later one. Pairing them can therefore only happen across the
 * whole attempt — normalizing a slice in isolation leaves every block painted as
 * still running, with its output nowhere on screen. Anchoring the merged event
 * back to the opening slice is what keeps the block at the moment the operation
 * began, which is the entire point of the chronological interleaving.
 *
 * Slices whose events were all absorbed into an earlier slice get no entry, and
 * their message is dropped rather than rendered empty.
 */
export function normalizeStructuredActivityEvents(
  activities: readonly OutputActivityEntry[]
): Map<OutputActivityEntry, CliEvent[]> {
  const eventsBySlice = new Map<OutputActivityEntry, CliEvent[]>();
  const slicesByIdentity = new Map<string, OutputActivityEntry[]>();
  for (const activity of activities) {
    if (activity.kind !== OUTPUT_ACTIVITY_KINDS.STRUCTURED) continue;
    const key = activityIdentityKey(activity);
    const slices = slicesByIdentity.get(key);
    if (slices) {
      slices.push(activity);
    } else {
      slicesByIdentity.set(key, [activity]);
    }
  }

  for (const slices of slicesByIdentity.values()) {
    // Slices a paged load already normalized pass through untouched (the
    // normalizer is not idempotent for streamed bash updates), unless a live
    // slice joined the attempt afterwards: its events may complete an
    // operation an earlier slice opened (a toolResult for a stubbed toolCall),
    // so the attempt is normalized as a whole.
    if (slices.every((slice) => slice.eventsNormalized)) {
      for (const slice of slices) {
        if (slice.events?.length) eventsBySlice.set(slice, slice.events);
      }
      continue;
    }
    const attemptEvents: CliEvent[] = [];
    const sliceByEventIndex: OutputActivityEntry[] = [];
    for (const slice of slices) {
      for (const event of slice.events ?? []) {
        attemptEvents.push(event);
        sliceByEventIndex.push(slice);
      }
    }

    for (const { event, sourceIndex } of normalizeCliEventsWithSource(
      attemptEvents
    )) {
      const slice = sliceByEventIndex[sourceIndex];
      const owned = eventsBySlice.get(slice);
      if (owned) {
        owned.push(event);
      } else {
        eventsBySlice.set(slice, [event]);
      }
    }
  }

  return eventsBySlice;
}
