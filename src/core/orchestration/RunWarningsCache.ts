import * as path from "path";
import type { RunWarning } from "../../types/CtrlYokeTypes";
import {
  TIMELINE_STORAGE_FILES,
  type WorkflowTimelineEvent,
} from "../../types/WorkflowTimelineTypes";
import { Log } from "../../utils/Log";
import { resolvedPathKey } from "../../utils/PathCasing";
import {
  createEmptyRunWarningFacts,
  deriveRunWarnings,
  foldTimelineEventIntoRunWarningFacts,
  isRunWarningRelevantTimelineEvent,
  sameRunWarnings,
  type MutableRunWarningFacts,
} from "../../utils/RunWarningDerivation";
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
 *    `appendEventLinesAndCommitManifest` whenever `entry.nextSequence` matches
 *    the batch's starting sequence — deriving warnings incrementally in O(batch)
 *    with zero full-file scans for the life of the run.
 * 3. **Live warning notifications:** when an incremental fold changes the
 *    derived warnings (or a warning-relevant event lands on a cold cache),
 *    registered listeners (`RunViewPublisher`) are notified so dashboard clients
 *    viewing that run see the warning immediately without reloading.
 */

interface CachedWarningsEntry {
  stamp: FileStamp | null;
  nextSequence?: number;
  facts: MutableRunWarningFacts;
  warnings: readonly RunWarning[];
}

export interface RunWarningsScanResult {
  facts: MutableRunWarningFacts;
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

const entries = new Map<string, CachedWarningsEntry>();
const inFlight = new Map<string, Promise<RunWarning[]>>();
const listeners = new Set<RunWarningsChangedListener>();

function cacheKey(manifestPath: string): string {
  return resolvedPathKey(manifestPath);
}

function eventsPathForManifest(manifestPath: string): string {
  return path.join(path.dirname(manifestPath), TIMELINE_STORAGE_FILES.EVENTS);
}

function inFlightKeyFor(key: string, stamp: FileStamp | null): string {
  return stamp ? `${key}|${stamp.size}:${stamp.mtimeMs}` : `${key}|null`;
}

function setEntry(key: string, entry: CachedWarningsEntry): void {
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    entries.delete(oldest);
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
  return stampFile(eventsPathForManifest(manifestPath));
}

/** Cached warnings for `manifestPath` if `events.jsonl` still matches `stamp`. */
export function lookupRunWarnings(
  manifestPath: string,
  stamp: FileStamp | null
): RunWarning[] | undefined {
  const key = cacheKey(manifestPath);
  const entry = entries.get(key);
  if (!entry) {
    return undefined;
  }
  if (!sameFileStamp(entry.stamp, stamp)) {
    entries.delete(key);
    return undefined;
  }
  entries.delete(key);
  entries.set(key, entry);
  return [...entry.warnings];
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
  const key = cacheKey(manifestPath);
  const warnings = deriveRunWarnings(facts);
  const existing = entries.get(key);
  const existingIsNewer =
    existing !== undefined &&
    ((existing.nextSequence !== undefined &&
      nextSequence !== undefined &&
      existing.nextSequence > nextSequence) ||
      (existing.stamp !== null &&
        stamp !== null &&
        existing.stamp.size > stamp.size));
  if (!existingIsNewer) {
    setEntry(key, {
      stamp,
      nextSequence,
      facts: {
        refusals: [...facts.refusals],
        ...(facts.lastFinalPassIndex !== undefined
          ? { lastFinalPassIndex: facts.lastFinalPassIndex }
          : {}),
      },
      warnings,
    });
  }
  return [...warnings];
}

/**
 * Returns cached warnings for `(manifestPath, stamp)`, coalescing concurrent
 * misses for the same stamp into a single scan.
 */
export async function getOrScanRunWarnings(
  manifestPath: string,
  stamp: FileStamp | null,
  scan: () => Promise<RunWarningsScanResult>
): Promise<RunWarning[]> {
  const cached = lookupRunWarnings(manifestPath, stamp);
  if (cached !== undefined) {
    return cached;
  }

  const key = cacheKey(manifestPath);
  const flightKey = inFlightKeyFor(key, stamp);
  let pending = inFlight.get(flightKey);
  if (!pending) {
    pending = scan()
      .then((result) =>
        storeRunWarnings(manifestPath, stamp, result.facts, result.nextSequence)
      )
      .finally(() => {
        if (inFlight.get(flightKey) === pending) {
          inFlight.delete(flightKey);
        }
      });
    inFlight.set(flightKey, pending);
  }
  return [...(await pending)];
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
  setEntry(cacheKey(manifestPath), {
    stamp,
    nextSequence,
    facts: createEmptyRunWarningFacts(),
    warnings: [],
  });
}

/**
 * Folds an already-committed in-process timeline batch into the cached facts
 * when the sequence is contiguous, avoiding a full-file rescan on later reads
 * and emitting a live change notification if the warnings changed.
 */
export function recordCommittedTimelineEvents(
  manifestPath: string,
  previousNextSequence: number,
  newNextSequence: number,
  events: readonly WorkflowTimelineEvent[],
  newStamp: FileStamp | null
): void {
  const key = cacheKey(manifestPath);
  const entry = entries.get(key);
  if (entry && entry.nextSequence === previousNextSequence) {
    let factsChanged = false;
    for (const event of events) {
      if (foldTimelineEventIntoRunWarningFacts(entry.facts, event)) {
        factsChanged = true;
      }
    }
    entry.stamp = newStamp;
    entry.nextSequence = newNextSequence;
    setEntry(key, entry);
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

  if (entry) {
    entries.delete(key);
  }
  if (events.some(isRunWarningRelevantTimelineEvent)) {
    emitWarningsChanged({ manifestPath });
  }
}

/** Drops the cached entry for `manifestPath` (e.g. after crash-tail truncation). */
export function invalidateRunWarningsFor(manifestPath: string): void {
  entries.delete(cacheKey(manifestPath));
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
  inFlight.clear();
}

/** @internal test seam — the cache is otherwise unobservable. */
export function runWarningsCacheSize(): number {
  return entries.size;
}
