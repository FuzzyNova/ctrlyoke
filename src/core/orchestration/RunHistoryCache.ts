import {
  buildPagedRunHistory,
  type PagedRunHistory,
} from "../../utils/RunViewPagedHistory";
import {
  RUN_VIEW_EFFECTIVE_PAGING_THRESHOLD_BYTES,
  RUN_VIEW_PAGE_BUDGET_BYTES,
  RUN_VIEW_LIGHT_LAYER_WARNING_BYTES,
} from "../../utils/RunViewPaging";
import type { WorkflowOutputHistory } from "../../types/OutputHistoryTypes";
import { Log } from "../../utils/Log";
import { secretRedactionService } from "../../utils/SecretRedactionService";

/** Most run histories kept at once; old entries drop out least-recently-used first. */
export const RUN_HISTORY_CACHE_MAX_ENTRIES = 3;
/** Target total serialized size; the newest entry is kept even when it exceeds it. */
export const RUN_HISTORY_CACHE_MAX_BYTES = 256 * 1024 * 1024;

export interface RunHistoryCacheLimits {
  maxEntries: number;
  maxBytes: number;
}

/** Everything that decides whether a stored history is still the one to serve. */
export interface RunHistoryCacheKeyParts {
  manifestPath: string;
  nextSequence: number;
  /** Manifest `lastUpdatedAt`, or the manifest file's mtime when it has none. */
  lastUpdatedAt: number;
  /**
   * Modification times of the files `loadHistory` reads besides the event log:
   * the manifest (some rewrites, such as token totals, leave `lastUpdatedAt`
   * alone) and the run's working file (`worktree`, `worktreeNotice` and
   * `stopReason` are projected from it without appending an event).
   */
  sourceFilesStamp: string;
  /** Serialized descriptor `importedFrom`, which is written onto the cached history. */
  importedFromKey: string;
}

interface RunHistoryCacheEntry {
  history: WorkflowOutputHistory;
  serialized: string;
  bytes: number;
  nextSequence: number;
  paged?: PagedRunHistory;
}

export interface RunHistoryCacheResult {
  /**
   * Redacted, serialized-size-measured history. Shared between clients, so it
   * must never be mutated. Marked as pre-redacted unless a secret registered
   * while it was being built, in which case the transports redact it again.
   */
  history: WorkflowOutputHistory;
  cacheHit: boolean;
}

/**
 * Holds the redacted `OutputHistory` of recently viewed runs so a reconnect
 * storm, or several clients on one run, read, redact and serialize it once.
 * The newest built entry is retained even if it exceeds the byte budget;
 * builds crossing a redaction-generation change are never retained.
 * Per-client fields stay outside it; see `RunViewPublisher.deliverRunView`.
 */
export class RunHistoryCache {
  private readonly entries = new Map<string, RunHistoryCacheEntry>();
  private readonly inFlight = new Map<
    string,
    Promise<RunHistoryCacheEntry | null>
  >();
  private readonly serializedByHistory = new WeakMap<object, string>();
  private readonly entryByHistory = new WeakMap<object, RunHistoryCacheEntry>();
  private totalBytes = 0;
  private hits = 0;
  private misses = 0;
  private generationOfClear = 0;

  constructor(
    private readonly limits: RunHistoryCacheLimits = {
      maxEntries: RUN_HISTORY_CACHE_MAX_ENTRIES,
      maxBytes: RUN_HISTORY_CACHE_MAX_BYTES,
    },
    private readonly pagingThresholdBytes = RUN_VIEW_EFFECTIVE_PAGING_THRESHOLD_BYTES
  ) {}

  /**
   * Returns the cached history for `parts`, building it with `build` on a
   * miss. Concurrent calls for one key share a single build. A failed build is
   * not remembered. `build` returns the unredacted history, or null when the
   * address has none.
   */
  async getOrBuild(
    parts: RunHistoryCacheKeyParts,
    build: () => Promise<WorkflowOutputHistory | null>
  ): Promise<RunHistoryCacheResult | null> {
    const generation = secretRedactionService.getRedactionGeneration();
    const key = RunHistoryCache.keyFor(parts, generation);

    const stored = this.entries.get(key);
    if (stored) {
      // Re-insert to mark most recently used.
      this.entries.delete(key);
      this.entries.set(key, stored);
      this.hits += 1;
      Log.debug(
        `[RunViewCache] hit key=${RunHistoryCache.describe(parts)} bytes=${stored.bytes} hits=${this.hits} misses=${this.misses}`
      );
      return { history: stored.history, cacheHit: true };
    }

    let pending = this.inFlight.get(key);
    if (!pending) {
      this.misses += 1;
      pending = this.buildEntry(key, parts, generation, build).finally(() => {
        this.inFlight.delete(key);
      });
      this.inFlight.set(key, pending);
    }
    const entry = await pending;
    return entry ? { history: entry.history, cacheHit: false } : null;
  }

  /** The history's JSON, computed once when it was cached; undefined for any other object. */
  getSerializedHistory(history: object): string | undefined {
    return this.serializedByHistory.get(history);
  }

  /** Lazily build the shared paged representation for oversized cached histories. */
  getDelivery(history: WorkflowOutputHistory): {
    nextSequence: number;
    paged?: PagedRunHistory;
  } {
    const entry = this.entryByHistory.get(history);
    if (!entry) return { nextSequence: 0 };
    if (entry.bytes > this.pagingThresholdBytes && !entry.paged) {
      const started = Date.now();
      const paged = buildPagedRunHistory(history, {
        pageBudgetBytes: RUN_VIEW_PAGE_BUDGET_BYTES,
        nextSequence: entry.nextSequence,
      });
      if (secretRedactionService.isRedactedAtCurrentGeneration(history)) {
        // The bodies come from the redacted history, so they are redacted too;
        // marking each page lets both transports pass it through by identity.
        secretRedactionService.markRedacted(paged.history);
        for (const page of Object.values(paged.pages)) {
          secretRedactionService.markRedacted(page);
        }
      }
      this.serializedByHistory.set(
        paged.history,
        JSON.stringify(paged.history)
      );
      entry.paged = paged;
      const { stats } = paged;
      const message = `[RunViewPaging] lightBytes=${stats.lightBytes} stubCount=${stats.stubCount} pageCount=${stats.pageCount} largestPage=${stats.pageBytes.max} buildMs=${Date.now() - started}`;
      Log.info(message);
      if (stats.lightBytes > RUN_VIEW_LIGHT_LAYER_WARNING_BYTES)
        Log.warn(message);
    }
    return { nextSequence: entry.nextSequence, paged: entry.paged };
  }

  /**
   * The stored entry for `parts` at the current redaction generation, without
   * building one. Does not count as a hit or miss. Undefined when the entry
   * is gone, was built across a secret registration, or has moved on.
   */
  peek(parts: RunHistoryCacheKeyParts): WorkflowOutputHistory | undefined {
    const key = RunHistoryCache.keyFor(
      parts,
      secretRedactionService.getRedactionGeneration()
    );
    return this.entries.get(key)?.history;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
    // Builds already running finish for their callers but are not stored.
    this.generationOfClear += 1;
  }

  get size(): number {
    return this.entries.size;
  }

  private async buildEntry(
    key: string,
    parts: RunHistoryCacheKeyParts,
    generation: string,
    build: () => Promise<WorkflowOutputHistory | null>
  ): Promise<RunHistoryCacheEntry | null> {
    const startedAt = Date.now();
    const clearEpoch = this.generationOfClear;
    const raw = await build();
    if (!raw) return null;

    const history = secretRedactionService.redactValue(raw);
    const serialized = JSON.stringify(history);
    const bytes = Buffer.byteLength(serialized, "utf8");
    const entry: RunHistoryCacheEntry = {
      history,
      serialized,
      bytes,
      nextSequence: parts.nextSequence,
    };
    this.entryByHistory.set(history, entry);

    // A secret registered mid-build means the redaction above may not cover it
    // and the key names a generation that is already gone: serve the result
    // unmarked (transports redact it again) and do not keep it.
    const generationUnchanged =
      secretRedactionService.getRedactionGeneration() === generation;
    if (generationUnchanged) {
      secretRedactionService.markRedacted(history);
    }
    this.serializedByHistory.set(history, serialized);

    const stored = generationUnchanged && clearEpoch === this.generationOfClear;
    if (stored) {
      this.store(key, entry);
      if (bytes > this.limits.maxBytes) {
        Log.info(
          `[RunViewCache] retained over-budget entry bytes=${bytes} budget=${this.limits.maxBytes}`
        );
      }
    }
    Log.info(
      `[RunViewCache] built key=${RunHistoryCache.describe(parts)} buildMs=${Date.now() - startedAt} bytes=${bytes} stored=${stored} hits=${this.hits} misses=${this.misses}`
    );
    return entry;
  }

  private store(key: string, entry: RunHistoryCacheEntry): void {
    this.entries.set(key, entry);
    this.totalBytes += entry.bytes;
    while (
      this.entries.size > 1 &&
      (this.entries.size > this.limits.maxEntries ||
        this.totalBytes > this.limits.maxBytes)
    ) {
      const oldestKey = this.entries.keys().next().value as string;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      this.totalBytes -= oldest?.bytes ?? 0;
    }
  }

  private static keyFor(
    parts: RunHistoryCacheKeyParts,
    generation: string
  ): string {
    return JSON.stringify([
      parts.manifestPath,
      parts.nextSequence,
      parts.lastUpdatedAt,
      parts.sourceFilesStamp,
      generation,
      parts.importedFromKey,
    ]);
  }

  private static describe(parts: RunHistoryCacheKeyParts): string {
    return `${parts.manifestPath}@${parts.nextSequence}/${parts.lastUpdatedAt}`;
  }
}
