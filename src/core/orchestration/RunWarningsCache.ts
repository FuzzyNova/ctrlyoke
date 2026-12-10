import type { RunWarning } from "../../types/CtrlYokeTypes";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";
import type { WorkflowTimelineEvent } from "../../types/WorkflowTimelineTypes";
import { BoundedLruCache } from "../../utils/BoundedLruCache";
import { Log } from "../../utils/Log";
import { resolvedPathKey } from "../../utils/PathCasing";
import {
  canTimelineEventChangeRunWarnings,
  createEmptyRunWarningFacts,
  deriveRunWarnings,
  foldTimelineEventIntoRunWarningFacts,
  sameRunWarnings,
  type MutableRunWarningFacts,
} from "../../utils/RunWarningDerivation";
import { eventsPathFromManifestPath } from "../../utils/WorkflowPaths";
import { sameFileStamp, stampFile, type FileStamp } from "./RunSummaryCache";

/**
 * Process-wide cache of derived run warnings (`OutputHistoryManager.findRunWarnings`),
 * keyed by each run's `manifest.json` path and validated against `events.jsonl`'s
 * `{ mtimeMs, size }` stamp.
 *
 * `RunViewPublisher.readAddressedRunView` runs inside `DashboardMessageRouter`'s
 * serialized `routeQueue`, so re-streaming a large run's `events.jsonl` on every
 * view load stalls every connected dashboard client.
 *
 * ## Keeping entries fresh without rescanning
 *
 * 1. **Settled runs (and external writers):** validated on read against
 *    `events.jsonl`'s `{ mtimeMs, size }` stamp (stamped *before* scanning,
 *    matching `RunSummaryCache`). `events.jsonl` is append-only, so any growth
 *    changes `size` even within a single Windows ~15.6 ms mtime tick.
 * 2. **Runs executing in this host:** `TimelineRecorder` seeds empty facts at
 *    `initializeRunAt` and folds every committed event batch in place at
 *    `appendEventLinesAndCommitManifest` whenever `entry.nextSequence` lands in
 *    (or past) the batch's sequence range — deriving warnings incrementally in
 *    O(batch) with zero full-file scans for the life of the run. Cold runs
 *    (resumed, reloaded, evicted) converge back onto this incremental path
 *    after a single coalesced scan: commits landing during the scan are
 *    buffered and replayed onto the scanned facts without double-counting.
 * 3. **Live warning notifications:** when an incremental fold changes the
 *    derived warnings (or a refusal / higher final-step pass lands on a cold
 *    cache), registered listeners (`RunViewPublisher`) are notified so
 *    dashboard clients viewing that run see the warning immediately without
 *    reloading.
 */

interface CachedWarningsEntry {
  stamp: FileStamp | null;
  nextSequence?: number;
  /** True once seeded or maintained by in-process `TimelineRecorder` commits. */
  incremental: boolean;
  facts: MutableRunWarningFacts;
  warnings: readonly RunWarning[];
}

interface CommittedTimelineBatch {
  previousNextSequence: number;
  newNextSequence: number;
  events: readonly WorkflowTimelineEvent[];
  stamp: FileStamp | null;
}

interface InFlightScan {
  stamp: FileStamp | null;
  promise?: Promise<RunWarning[]>;
  committedBatches: CommittedTimelineBatch[];
  invalidated: boolean;
}

export interface RunWarningsScanResult {
  facts: MutableRunWarningFacts;
  uncommittedThrough?: number;
  nextSequence?: number;
}

export interface RunWarningsChangedEvent {
  manifestPath: string;
  /**
   * The new derived warnings when known from an incremental update, or
   * `undefined` when a warning-relevant event landed while the cache was cold
   * (so a listener with an active viewer should call `findRunWarnings`).
   */
  warnings?: RunWarning[];
}

type RunWarningsChangedListener = (event: RunWarningsChangedEvent) => void;

const MAX_ENTRIES = 500;

const entries = new BoundedLruCache<string, CachedWarningsEntry>(MAX_ENTRIES);
/** Highest final-step pass index observed per run, for cold-cache notification gating. */
const observedFinalPasses = new BoundedLruCache<string, number>(MAX_ENTRIES);
/** At most one scan in flight per run (`resolvedPathKey(manifestPath)`). */
const inFlight = new Map<string, InFlightScan>();
const listeners = new Set<RunWarningsChangedListener>();

function cacheKey(manifestPath: string): string {
  return resolvedPathKey(manifestPath);
}

function cloneFacts(facts: MutableRunWarningFacts): MutableRunWarningFacts {
  return {
    refusals: [...facts.refusals],
    ...(facts.lastFinalPassIndex !== undefined
      ? { lastFinalPassIndex: facts.lastFinalPassIndex }
      : {}),
  };
}

function newerFileStamp(
  a: FileStamp | null,
  b: FileStamp | null
): FileStamp | null {
  if (a === null) return b;
  if (b === null) return a;
  if (b.size > a.size) return b;
  if (a.size > b.size) return a;
  return b.mtimeMs >= a.mtimeMs ? b : a;
}

function recordObservedFinalPass(key: string, loopIndex: number): void {
  const existing = observedFinalPasses.peek(key);
  if (existing === undefined || loopIndex > existing) {
    observedFinalPasses.set(key, loopIndex);
  }
}

function emitWarningsChanged(event: RunWarningsChangedEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (error) {
      Log.warn("[RunWarningsCache] listener threw:", error);
    }
  }
}

/**
 * Stamps `events.jsonl` beside `manifestPath`. Callers must stamp **before**
 * scanning so a write during the scan can only produce a conservative miss on
 * the next read, never a stale cache entry.
 */
export async function stampEventsFile(
  manifestPath: string
): Promise<FileStamp | null> {
  return stampFile(eventsPathFromManifestPath(manifestPath));
}

/**
 * Cached warnings for `manifestPath` if `events.jsonl` still matches `stamp`.
 */
export function lookupRunWarnings(
  manifestPath: string,
  stamp: FileStamp | null
): RunWarning[] | undefined {
  const key = cacheKey(manifestPath);
  const entry = entries.peek(key);
  if (!entry) {
    return undefined;
  }
  if (sameFileStamp(entry.stamp, stamp)) {
    entries.get(key);
    return [...entry.warnings];
  }
  if (
    entry.incremental &&
    entry.stamp !== null &&
    stamp !== null &&
    stamp.size > entry.stamp.size
  ) {
    // A pending append may still fold into this entry.
    return undefined;
  }
  entries.delete(key);
  return undefined;
}

function storeRunWarningsInternal(
  manifestPath: string,
  stamp: FileStamp | null,
  facts: MutableRunWarningFacts,
  nextSequence: number | undefined,
  incremental: boolean
): RunWarning[] {
  const key = cacheKey(manifestPath);
  const warnings = deriveRunWarnings(facts);
  if (facts.lastFinalPassIndex !== undefined) {
    recordObservedFinalPass(key, facts.lastFinalPassIndex);
  }
  const existing = entries.peek(key);
  const existingIsNewer =
    existing !== undefined &&
    ((existing.nextSequence !== undefined &&
      nextSequence !== undefined &&
      (existing.nextSequence > nextSequence ||
        (existing.incremental &&
          !incremental &&
          existing.nextSequence === nextSequence &&
          existing.stamp !== null &&
          (stamp === null || existing.stamp.size >= stamp.size)))) ||
      (existing.stamp !== null &&
        stamp !== null &&
        existing.stamp.size > stamp.size));
  if (!existingIsNewer) {
    entries.set(key, {
      stamp,
      nextSequence,
      incremental,
      facts: cloneFacts(facts),
      warnings,
    });
  }
  return [...warnings];
}

/**
 * Stores freshly scanned warning facts against the stamp captured before the
 * scan. Refuses to overwrite an entry that an in-process append already
 * advanced past this scan.
 */
export function storeRunWarnings(
  manifestPath: string,
  stamp: FileStamp | null,
  facts: MutableRunWarningFacts,
  nextSequence?: number
): RunWarning[] {
  return storeRunWarningsInternal(
    manifestPath,
    stamp,
    facts,
    nextSequence,
    false
  );
}

/**
 * Returns cached warnings for `(manifestPath, stamp)`, coalescing concurrent
 * misses per run so at most one scan is in flight for a given `manifestPath`.
 */
export async function getOrScanRunWarnings(
  manifestPath: string,
  stamp: FileStamp | null,
  scan: () => Promise<RunWarningsScanResult>
): Promise<RunWarning[]> {
  const key = cacheKey(manifestPath);
  for (;;) {
    const cached = lookupRunWarnings(manifestPath, stamp);
    if (cached !== undefined) {
      return cached;
    }

    const existingFlight = inFlight.get(key);
    if (existingFlight?.promise && !existingFlight.invalidated) {
      const result = await existingFlight.promise;
      if (existingFlight.invalidated) continue;
      if (sameFileStamp(existingFlight.stamp, stamp)) {
        return [...result];
      }
      const afterFlight = lookupRunWarnings(manifestPath, stamp);
      if (afterFlight !== undefined) {
        return afterFlight;
      }
      continue;
    }

    const flight: InFlightScan = {
      stamp,
      committedBatches: [],
      invalidated: false,
    };
    inFlight.set(key, flight);
    let promise: Promise<RunWarning[]>;
    try {
      promise = scan()
        .then((result) => {
          const facts = cloneFacts(result.facts);
          let nextSequence = result.nextSequence;
          let effectiveStamp = stamp;
          let becameIncremental = false;

          if (!flight.invalidated && nextSequence !== undefined) {
            for (const batch of flight.committedBatches) {
              if (batch.newNextSequence < nextSequence) {
                effectiveStamp = newerFileStamp(effectiveStamp, batch.stamp);
                continue;
              }
              if (batch.previousNextSequence <= nextSequence) {
                for (const event of batch.events) {
                  if (event.sequence < nextSequence) {
                    continue;
                  }
                  foldTimelineEventIntoRunWarningFacts(facts, event);
                  becameIncremental = true;
                }
                nextSequence = batch.newNextSequence;
                effectiveStamp = newerFileStamp(effectiveStamp, batch.stamp);
                continue;
              }
              // Gap between scanned sequence and committed batch; stop replaying.
              break;
            }
          }

          if (
            flight.invalidated ||
            (result.uncommittedThrough !== undefined &&
              (nextSequence === undefined ||
                nextSequence <= result.uncommittedThrough))
          ) {
            return deriveRunWarnings(facts);
          }
          const previous = entries.peek(key);
          const warnings = storeRunWarningsInternal(
            manifestPath,
            effectiveStamp,
            facts,
            nextSequence,
            becameIncremental
          );
          if (
            previous?.incremental &&
            entries.peek(key) !== previous &&
            !sameRunWarnings(previous.warnings, warnings)
          ) {
            emitWarningsChanged({ manifestPath, warnings });
          }
          return warnings;
        })
        .finally(() => {
          if (inFlight.get(key) === flight) {
            inFlight.delete(key);
          }
        });
    } catch (error) {
      if (inFlight.get(key) === flight) {
        inFlight.delete(key);
      }
      throw error;
    }
    flight.promise = promise;
    const result = await promise;
    if (flight.invalidated) continue;
    return [...result];
  }
}

/**
 * Seeds empty warning facts for a freshly created run timeline so subsequent
 * in-process appends derive warnings incrementally without ever scanning.
 */
export function seedInitializedRunWarnings(
  manifestPath: string,
  stamp: FileStamp | null,
  nextSequence: number
): void {
  const key = cacheKey(manifestPath);
  observedFinalPasses.delete(key);
  entries.set(key, {
    stamp,
    nextSequence,
    incremental: true,
    facts: createEmptyRunWarningFacts(),
    warnings: [],
  });
}

/**
 * Folds an already-committed in-process timeline batch into the cached facts
 * when the sequence is contiguous (or overlaps an in-flight scan's highest
 * read event), avoiding a full-file rescan on later reads and emitting a live
 * change notification only when warnings can actually change.
 */
export function recordCommittedTimelineEvents(
  manifestPath: string,
  previousNextSequence: number,
  newNextSequence: number,
  events: readonly WorkflowTimelineEvent[],
  newStamp: FileStamp | null
): void {
  const key = cacheKey(manifestPath);
  const entry = entries.peek(key);
  if (entry && entry.nextSequence !== undefined) {
    if (entry.nextSequence > newNextSequence) {
      entry.stamp = newerFileStamp(entry.stamp, newStamp);
      entries.set(key, entry);
      return;
    }
    if (entry.nextSequence >= previousNextSequence) {
      let factsChanged = false;
      for (const event of events) {
        if (event.sequence < entry.nextSequence) {
          continue;
        }
        entry.incremental = true;
        if (foldTimelineEventIntoRunWarningFacts(entry.facts, event)) {
          factsChanged = true;
        }
      }
      entry.stamp = newerFileStamp(entry.stamp, newStamp);
      entry.nextSequence = newNextSequence;
      entries.set(key, entry);
      if (entry.facts.lastFinalPassIndex !== undefined) {
        recordObservedFinalPass(key, entry.facts.lastFinalPassIndex);
      }
      if (factsChanged) {
        const nextWarnings = deriveRunWarnings(entry.facts);
        if (!sameRunWarnings(entry.warnings, nextWarnings)) {
          entry.warnings = nextWarnings;
          emitWarningsChanged({
            manifestPath,
            warnings: [...nextWarnings],
          });
        }
      }
      return;
    }
    entries.delete(key);
  } else if (entry) {
    entries.delete(key);
  }

  const activeFlight = inFlight.get(key);
  if (activeFlight && !activeFlight.invalidated) {
    activeFlight.committedBatches.push({
      previousNextSequence,
      newNextSequence,
      events,
      stamp: newStamp,
    });
  }

  let observedFinalPass = observedFinalPasses.peek(key);
  let canChange = false;
  for (const event of events) {
    if (canTimelineEventChangeRunWarnings(event, observedFinalPass)) {
      canChange = true;
    }
    if (
      "target" in event &&
      event.target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
      (observedFinalPass === undefined ||
        event.target.loopIndex > observedFinalPass)
    ) {
      observedFinalPass = event.target.loopIndex;
    }
  }
  if (observedFinalPass !== undefined) {
    observedFinalPasses.set(key, observedFinalPass);
  }
  if (canChange) {
    emitWarningsChanged({ manifestPath });
  }
}

/** Drops the cached entry for `manifestPath` (e.g. after crash-tail truncation). */
export function invalidateRunWarningsFor(manifestPath: string): void {
  const key = cacheKey(manifestPath);
  entries.delete(key);
  observedFinalPasses.delete(key);
  const activeFlight = inFlight.get(key);
  if (activeFlight) {
    activeFlight.invalidated = true;
  }
}

/** Subscribe to live warning changes committed by this host. */
export function onRunWarningsChanged(
  listener: RunWarningsChangedListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Drops every entry. For host disposal and tests. */
export function clearRunWarningsCache(): void {
  entries.clear();
  observedFinalPasses.clear();
  for (const flight of inFlight.values()) {
    flight.invalidated = true;
  }
  inFlight.clear();
}

/** @internal test seam — the cache is otherwise unobservable. */
export function runWarningsCacheSize(): number {
  return entries.size;
}
