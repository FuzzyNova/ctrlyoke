import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { Worker } from "worker_threads";
import {
  type HistorySearchDocument,
  type HistorySearchFilters,
  type HistorySearchQuery,
  type HistorySearchResponse,
  type HistorySearchResult,
} from "../../types/WorkflowTimelineTypes";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { getErrorMessage, getErrnoCode } from "../../utils/ErrorUtils";
import { Log } from "../../utils/Log";
import { findExistingWorkerPath } from "../../utils/WorkerPath";
import { getFrozenRunHistoryLocation } from "../../utils/RunHistoryStoragePolicy";
import {
  HISTORY_SEARCH_COUNT_STATES,
  HISTORY_SEARCH_INDEX_STATES,
  HISTORY_SEARCH_REBUILD_MESSAGE_TYPES,
  NODE_ERROR_CODES,
} from "../../types/DashboardConstants";
import { HistorySearchDocumentCache } from "./HistorySearchDocumentCache";
import {
  matchesFilters,
  normalizeHistorySearchFilters,
  normalizeHistorySearchQueryKey,
} from "./HistorySearchFilters";
import {
  getHistorySearchDocumentDedupeKey,
  projectHistorySearchResult,
} from "./HistorySearchResultUtils";
import {
  checkHistorySearchIndexFreshness,
  DOCUMENTS_DIR_NAME,
  MANIFEST_FILE_NAME,
  REBUILD_WORKER_MAX_OLD_GENERATION_MB,
  type HistorySearchIndexManifest,
  type HistorySearchRebuildWorkerData,
  type HistorySearchRebuildWorkerMessage,
} from "./historySearchRebuildWorker";
import {
  getSearchIndexDir,
  INDEX_SCHEMA_VERSION,
} from "./HistorySearchIndexLayout";
import {
  listDocumentShardEntries,
  readShardDocuments,
  streamHistorySearchDocuments,
  type HistorySearchShardEntry,
} from "./HistorySearchShardScanner";
import {
  scanHistoryRunDeep,
  type HistoryWorkflowNameResolver,
} from "./HistoryRunDeepScanner";
import {
  createHistorySearchMatcher,
  disposeHistorySearchMatcher,
  findHistorySearchMatch,
  HistorySearchMatcherCancelledError,
} from "./HistorySearchMatcher";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import type { WorkflowKey } from "../../types/CtrlYokeTypes";
export { MAX_INDEXED_TEXT_LENGTH } from "./historySearchRebuildWorker";
const MIN_QUERY_LENGTH = 2;
const DEFAULT_LIMIT = 50;

/**
 * Upper bound on the projected results retained for random-access paging.
 * A result is far smaller than the document it came from (a bounded snippet
 * instead of up to `MAX_INDEXED_TEXT_LENGTH` of text), but a degenerate query
 * can still match most of a large index, so the snapshot is capped rather than
 * left to grow with the match count.
 */
const MAX_SNAPSHOT_RESULTS = 50000;

/**
 * Upper bound on results retained across *every* cached query snapshot
 * combined, not a per-query count. A single snapshot can already hold up to
 * MAX_SNAPSHOT_RESULTS (50,000) results, so capping by entry count would not
 * be a memory bound — a handful of large snapshots could still blow past any
 * reasonable footprint. 150,000 is 3x the per-query cap: enough for a few
 * alternating queries (a query, a refinement, a query typed again) to stay
 * cached at once without unbounding memory. Oldest entries are evicted first
 * once a new snapshot would push the total over this budget.
 */
const MAX_SNAPSHOT_CACHE_TOTAL_RESULTS = 150000;

/**
 * The deduped, sorted result list accumulated for one query so far, kept so
 * that paging through it costs O(page) instead of re-scanning every indexed
 * document. `complete` is false while the scan stopped early (a page was
 * satisfied before the index was exhausted) — `results` is then a correctly
 * ordered *prefix* of the full match list, not the whole thing, and `cursor`
 * carries the state needed to resume scanning past it.
 */
interface HistorySearchMatchSnapshot {
  results: HistorySearchResult[];
  complete: boolean;
  cursor?: HistorySearchScanCursor;
}

/**
 * Resumption state for an early-terminated scan. `shardOrder` is the full,
 * already-resolved shard visit order for this query's index snapshot,
 * retained so resuming never re-reads the documents directory or re-derives
 * a shard's `startedAt`. `nextShardIndex` is a shard boundary, never a
 * mid-shard offset: a shard is one run, and a `startedAt` tie group (which
 * may span more than one shard) must be scanned in full before any of it is
 * finalized anyway (see `scanForMatches`), so a shard boundary is always the
 * next safe place to resume from — a mid-shard line cursor would add
 * complexity a single run's size never justifies. `seenDedupeKeys` and
 * `documentsScanned` are running totals carried forward so resuming can
 * neither re-admit a duplicate nor lose scan-progress accounting.
 */
interface HistorySearchScanCursor {
  shardOrder: HistorySearchShardEntry[];
  nextShardIndex: number;
  seenDedupeKeys: Set<string>;
  documentsScanned: number;
}

/**
 * Thrown when a search is abandoned because a newer search for the same
 * client superseded it (see `DashboardMessageRouter`'s SEARCH_HISTORY handler).
 * Callers must not treat this as a search failure — in particular,
 * `HistorySearchService.search` must not fall back to a disk scan for it.
 */
export class HistorySearchCancelledError extends Error {
  constructor() {
    super("History search cancelled: superseded by a newer search");
    this.name = "HistorySearchCancelledError";
  }
}

interface ProjectedHistorySearchMatch {
  result: HistorySearchResult;
  dedupeKey: string;
  timestampMs: number;
  sequence: number;
}

export interface HistorySearchIndexSearchOptions {
  allowRebuild?: boolean;
  /** Start or join a rebuild without waiting for it in the search request. */
  rebuildInBackground?: boolean;
  waitForLiveLock?: boolean;
  snippetChars?: number;
}

/**
 * Reports progress while `search()` is blocked on a synchronous, full index
 * rebuild (no usable cached index) so a caller can surface something better
 * than an indefinite spinner. Not invoked for the background refresh path
 * (`enqueueWorkspaceRefresh`) — nothing is waiting on that one.
 */
export type IndexRebuildProgressCallback = (
  processedRuns: number,
  totalRuns: number
) => void;

/**
 * Reports interim matches while a scan is still running, so a caller can
 * surface results before the requested page is fully satisfied. Only fired
 * for a scan that has to keep going past what early termination alone can
 * shortcut — a rare term (or one with matches only in old runs) still reads
 * most or all of the index before `search()` would otherwise return anything.
 * Each call carries every match found so far for the request's page window,
 * not a delta, mirroring how the final response is built
 * (`buildPageResponse`) so a caller can treat every call — partial or final —
 * the same way.
 */
export type PartialSearchResultsCallback = (
  partialResponse: HistorySearchResponse
) => void;

export interface RefreshOutcome {
  failed: boolean;
  error?: unknown;
}

export class HistorySearchIndexService {
  protected get maxSnapshotResults(): number {
    return MAX_SNAPSHOT_RESULTS;
  }
  private loadedWorkspacePath?: string;
  private loadedManifest?: HistorySearchIndexManifest;
  // Insertion order doubles as recency order (oldest first): a hit is
  // deleted and re-set to bump it to the newest position, so the map can be
  // evicted from the front. See `getSnapshot`/`rememberSnapshot`.
  private readonly matchSnapshots = new Map<
    string,
    HistorySearchMatchSnapshot
  >();
  private matchSnapshotResultTotal = 0;
  private rebuildPromise?: Promise<RefreshOutcome>;
  private lastRefreshOutcome?: RefreshOutcome;
  private rebuildQueued = false;
  private readonly lineageRepository = new WorkflowLineageRepository();
  private readonly documentCache = new HistorySearchDocumentCache(
    ConfigurationUtils.getHistorySearchCacheBudgetBytes()
  );

  async search(
    request: HistorySearchQuery,
    workspaceFolderPath: string,
    onRebuildProgress?: IndexRebuildProgressCallback,
    signal?: AbortSignal,
    onPartialResults?: PartialSearchResultsCallback,
    options?: HistorySearchIndexSearchOptions
  ): Promise<HistorySearchResponse> {
    if (signal?.aborted) {
      throw new HistorySearchCancelledError();
    }
    this.documentCache.setBudgetBytes(
      ConfigurationUtils.getHistorySearchCacheBudgetBytes()
    );
    const normalizedQuery = request.query.trim();
    const validationMatcher = createHistorySearchMatcher(
      normalizedQuery,
      request.regex === true
    );
    if (normalizedQuery.length < MIN_QUERY_LENGTH) {
      disposeHistorySearchMatcher(validationMatcher);
      return this.emptyResponse(
        normalizedQuery,
        HISTORY_SEARCH_INDEX_STATES.READY
      );
    }
    disposeHistorySearchMatcher(validationMatcher);

    const searchStart = Date.now();
    const offset = Math.max(0, Math.floor(request.offset ?? 0));
    const limit = Math.max(1, request.limit || DEFAULT_LIMIT);
    const targetCount = request.exhaustive ? undefined : offset + limit;
    const pageTargetCount = offset + limit;
    const retainedResultCount = request.exhaustive
      ? pageTargetCount
      : Number.POSITIVE_INFINITY;
    const snapshotKey = this.getSnapshotKey(
      workspaceFolderPath,
      normalizedQuery,
      request.filters,
      Boolean(request.deep),
      Boolean(request.regex),
      options?.snippetChars
    );

    // An exhaustive scan retains only its requested prefix, so it cannot be
    // stored as a complete snapshot without making later offset pages wrong.
    const cachedSnapshot = request.exhaustive
      ? undefined
      : this.getSnapshot(snapshotKey);
    if (cachedSnapshot) {
      // Paging inside a result set the client is already scrolling is
      // answered from the snapshot its first page came from, with no
      // readiness check and no rescan — provided the snapshot already covers
      // the requested window. Both halves of "no readiness check" matter: the
      // freshness check alone costs a stat per indexed run, and re-deriving
      // matches against a meanwhile-rebuilt index would renumber every offset
      // underneath the client's scroll position.
      if (offset > 0) {
        if (
          cachedSnapshot.complete ||
          cachedSnapshot.results.length >= pageTargetCount
        ) {
          Log.debug(
            `[HistorySearchIndexService] search page from snapshot: query="${normalizedQuery}" offset=${offset} matches=${cachedSnapshot.results.length} totalMs=${Date.now() - searchStart}`
          );
          return this.buildPageResponse(
            normalizedQuery,
            cachedSnapshot.results,
            offset,
            limit,
            cachedSnapshot.complete
          );
        }
        // The requested window falls beyond the retained prefix and the scan
        // never reached the end of the index. Resume it from the retained
        // cursor instead of restarting from shard zero.
        return this.extendSnapshotAndRespond(
          snapshotKey,
          cachedSnapshot,
          workspaceFolderPath,
          normalizedQuery,
          request.filters,
          Boolean(request.deep),
          Boolean(request.regex),
          offset,
          limit,
          pageTargetCount,
          options?.snippetChars,
          searchStart,
          signal,
          onPartialResults
        );
      }

      // A re-issued query (offset 0) reuses the snapshot only when the index
      // has not changed since it was built — checked via the same freshness
      // signal `ensureReady` uses below, not skipped outright. An immediate
      // repeat of the same query is the common case this serves; a query
      // re-issued after the index changed (e.g. a workflow just completed)
      // must still see the new data, so it falls through to a full rescan.
      await this.loadIfPossible(workspaceFolderPath);
      if (signal?.aborted) {
        throw new HistorySearchCancelledError();
      }
      const freshForReuse =
        this.loadedWorkspacePath === workspaceFolderPath &&
        this.loadedManifest !== undefined &&
        (await this.isManifestFresh(workspaceFolderPath, this.loadedManifest));
      if (freshForReuse) {
        if (
          cachedSnapshot.complete ||
          cachedSnapshot.results.length >= pageTargetCount
        ) {
          Log.debug(
            `[HistorySearchIndexService] search page-0 from snapshot (index unchanged): query="${normalizedQuery}" matches=${cachedSnapshot.results.length} totalMs=${Date.now() - searchStart}`
          );
          return this.buildPageResponse(
            normalizedQuery,
            cachedSnapshot.results,
            offset,
            limit,
            cachedSnapshot.complete
          );
        }
        // The index is unchanged, but the retained prefix doesn't yet cover
        // this request's limit (e.g. a larger page than the one that built
        // the snapshot) — extend it instead of rescanning from the start.
        return this.extendSnapshotAndRespond(
          snapshotKey,
          cachedSnapshot,
          workspaceFolderPath,
          normalizedQuery,
          request.filters,
          Boolean(request.deep),
          Boolean(request.regex),
          offset,
          limit,
          pageTargetCount,
          options?.snippetChars,
          searchStart,
          signal,
          onPartialResults
        );
      }
      // The index changed since the snapshot was built — fall through to a
      // full rescan below.
    }

    const buildInProgress = Boolean(this.rebuildPromise);
    let indexState: HistorySearchResponse["indexState"];
    Log.debug(
      `[HistorySearchIndexService] search start: query="${normalizedQuery}" offset=${offset} buildInProgress=${buildInProgress}`
    );
    if (!buildInProgress) {
      indexState = await this.ensureReady(
        workspaceFolderPath,
        onRebuildProgress,
        options?.allowRebuild !== false,
        signal,
        options?.waitForLiveLock === true,
        options?.rebuildInBackground === true
      );
    } else {
      await this.loadIfPossible(workspaceFolderPath);
      indexState = HISTORY_SEARCH_INDEX_STATES.BUILDING;
    }
    if (signal?.aborted) {
      throw new HistorySearchCancelledError();
    }
    const readyDurationMs = Date.now() - searchStart;

    const matchStart = Date.now();
    const {
      newResults,
      complete,
      cursor,
      cancelled,
      deepScannedRuns,
      totalMatchCount,
    } = await this.scanForMatches(
      workspaceFolderPath,
      normalizedQuery,
      request.filters,
      Boolean(request.regex),
      targetCount,
      0,
      retainedResultCount,
      undefined,
      Boolean(request.deep),
      options?.snippetChars,
      signal,
      onPartialResults
        ? (resultsSoFar, totalMatchCount) =>
            onPartialResults(
              this.buildPageResponse(
                normalizedQuery,
                resultsSoFar,
                offset,
                limit,
                false,
                totalMatchCount,
                indexState
              )
            )
        : undefined
    );
    if (cancelled) {
      Log.debug(
        `[HistorySearchIndexService] search cancelled: query="${normalizedQuery}" deep=${Boolean(request.deep)} deepScannedRuns=${deepScannedRuns} documentsScanned=${cursor.documentsScanned} elapsedMs=${Date.now() - searchStart}`
      );
      throw new HistorySearchCancelledError();
    }
    if (!request.exhaustive) {
      this.storeSnapshot(snapshotKey, newResults, complete, cursor);
    }

    Log.info(
      `[HistorySearchIndexService] search complete: query="${normalizedQuery}" deep=${Boolean(request.deep)} exhaustive=${Boolean(request.exhaustive)} deepScannedRuns=${deepScannedRuns} documentsScanned=${cursor.documentsScanned} matches=${totalMatchCount} retainedResults=${newResults.length} countState=${complete ? HISTORY_SEARCH_COUNT_STATES.EXACT : HISTORY_SEARCH_COUNT_STATES.AT_LEAST} readyMs=${readyDurationMs} matchMs=${Date.now() - matchStart} totalMs=${Date.now() - searchStart} indexState=${indexState}`
    );

    return this.buildPageResponse(
      normalizedQuery,
      newResults,
      offset,
      limit,
      complete,
      totalMatchCount,
      indexState
    );
  }

  /**
   * Extends a snapshot that doesn't yet cover the requested window by
   * resuming the scan from its retained cursor, then answers the request from
   * the combined results. Shared by the offset>0 deep-paging path and the
   * offset===0 "index unchanged but a bigger page was asked for" path.
   */
  private async extendSnapshotAndRespond(
    snapshotKey: string,
    snapshot: HistorySearchMatchSnapshot,
    workspaceFolderPath: string,
    normalizedQuery: string,
    filters: HistorySearchFilters | undefined,
    deep: boolean,
    regex: boolean,
    offset: number,
    limit: number,
    targetCount: number,
    snippetChars: number | undefined,
    searchStart: number,
    signal?: AbortSignal,
    onPartialResults?: PartialSearchResultsCallback
  ): Promise<HistorySearchResponse> {
    const matchStart = Date.now();
    const {
      newResults,
      complete,
      cursor,
      addedDedupeKeys,
      cancelled,
      deepScannedRuns,
      totalMatchCount,
    } = await this.scanForMatches(
      workspaceFolderPath,
      normalizedQuery,
      filters,
      regex,
      targetCount,
      snapshot.results.length,
      Number.POSITIVE_INFINITY,
      snapshot.cursor,
      deep,
      snippetChars,
      signal,
      onPartialResults
        ? (resultsSoFar, totalMatchCount) =>
            onPartialResults(
              this.buildPageResponse(
                normalizedQuery,
                snapshot.results.concat(resultsSoFar),
                offset,
                limit,
                false,
                totalMatchCount
              )
            )
        : undefined
    );
    if (cancelled) {
      Log.debug(
        `[HistorySearchIndexService] search cancelled while extending snapshot: query="${normalizedQuery}" deep=${deep} deepScannedRuns=${deepScannedRuns} documentsScanned=${cursor.documentsScanned}`
      );
      throw new HistorySearchCancelledError();
    }
    const combined = snapshot.results.concat(newResults);
    if (!this.storeSnapshot(snapshotKey, combined, complete, cursor)) {
      // The previous snapshot remains available with its old cursor. Since a
      // resumed scan shares that cursor's Set, undo its admissions so the next
      // extension can rescan them rather than silently skipping matches.
      for (const key of addedDedupeKeys) {
        cursor.seenDedupeKeys.delete(key);
      }
    }

    Log.info(
      `[HistorySearchIndexService] search extended snapshot: query="${normalizedQuery}" deep=${deep} deepScannedRuns=${deepScannedRuns} resumedAtShard=${snapshot.cursor?.nextShardIndex ?? 0} newDocumentsScanned=${cursor.documentsScanned - (snapshot.cursor?.documentsScanned ?? 0)} totalDocumentsScanned=${cursor.documentsScanned} newMatches=${newResults.length} totalMatches=${totalMatchCount} countState=${complete ? HISTORY_SEARCH_COUNT_STATES.EXACT : HISTORY_SEARCH_COUNT_STATES.AT_LEAST} matchMs=${Date.now() - matchStart} totalMs=${Date.now() - searchStart}`
    );

    return this.buildPageResponse(
      normalizedQuery,
      combined,
      offset,
      limit,
      complete,
      totalMatchCount
    );
  }

  /**
   * Looks up a cached query snapshot and bumps it to most-recently-used.
   */
  private getSnapshot(key: string): HistorySearchMatchSnapshot | undefined {
    const snapshot = this.matchSnapshots.get(key);
    if (!snapshot) {
      return undefined;
    }
    this.matchSnapshots.delete(key);
    this.matchSnapshots.set(key, snapshot);
    return snapshot;
  }

  /**
   * Caches (or replaces) a query's accumulated result list, evicting the
   * oldest entries first if the new total would exceed
   * `MAX_SNAPSHOT_CACHE_TOTAL_RESULTS`. A result list over
   * `MAX_SNAPSHOT_RESULTS` is not retained at all — the previous, smaller
   * entry (if any) is left in place rather than replaced with something that
   * would immediately blow the per-query cap, since it remains valid, if
   * still incomplete, data a later request can extend further.
   */
  private storeSnapshot(
    key: string,
    results: HistorySearchResult[],
    complete: boolean,
    cursor: HistorySearchScanCursor | undefined
  ): boolean {
    if (results.length > this.maxSnapshotResults) {
      Log.info(
        `[HistorySearchIndexService] match snapshot not retained: matches=${results.length} exceeds ${this.maxSnapshotResults}`
      );
      return false;
    }
    const existing = this.matchSnapshots.get(key);
    if (existing) {
      this.matchSnapshotResultTotal -= existing.results.length;
      this.matchSnapshots.delete(key);
    }
    this.matchSnapshots.set(key, {
      results,
      complete,
      cursor: complete ? undefined : cursor,
    });
    this.matchSnapshotResultTotal += results.length;

    while (
      this.matchSnapshotResultTotal > MAX_SNAPSHOT_CACHE_TOTAL_RESULTS &&
      this.matchSnapshots.size > 1
    ) {
      const oldestKey = this.matchSnapshots.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const oldest = this.matchSnapshots.get(oldestKey);
      this.matchSnapshots.delete(oldestKey);
      this.matchSnapshotResultTotal -= oldest?.results.length ?? 0;
    }
    return true;
  }

  private dropSnapshots(): void {
    this.matchSnapshots.clear();
    this.matchSnapshotResultTotal = 0;
  }

  /**
   * Scans shards in descending `startedAt` order (see
   * `HistorySearchShardScanner`), filtering, projecting, and deduping
   * documents into new results, and stops as soon as `alreadyCollectedCount +
   * newResults.length` reaches `targetCount` — *provided* the `startedAt`
   * group currently being scanned has been finished first.
   *
   * That last part is not an optimization detail: shards are visited a whole
   * run at a time, and dedupe removes rows, so a row's deduped position can
   * only be trusted once everything sorted ahead of it — including every
   * other shard sharing its run's `startedAt` — has been accounted for.
   * Terminating the instant the raw match count reaches `targetCount` would
   * both cut a tied `startedAt` group in half (wrong order) and could still
   * under-fill the page once dedupe drops some of what was "found" (wrong
   * count). Buffering a group, sorting it, deduping it against everything
   * scanned so far, and checking the target only at the *next* group's
   * boundary satisfies both at once — with no arbitrary lookahead margin
   * needed, because the group itself is the margin.
   *
   * `resume`, when provided, continues an earlier call's scan from its
   * retained shard index and dedupe set instead of starting over — see
   * `HistorySearchScanCursor`. Returns *new* results only (not the caller's
   * already-collected prefix); the caller concatenates.
   *
   * `onPartialResultsFound`, when provided, is called with the (copied) *new*
   * results found so far every time a finished group adds at least one — i.e.
   * at the same group boundaries the early-termination check above uses, so
   * a partial push is exactly as safe to trust (ordering/dedupe-wise) as a
   * final one. It is never called for a group that matched nothing, which is
   * what keeps this from firing once per shard on a large index.
   */
  private async scanForMatches(
    workspaceFolderPath: string,
    normalizedQuery: string,
    filters: HistorySearchFilters | undefined,
    regex: boolean,
    targetCount: number | undefined,
    alreadyCollectedCount: number,
    retainedResultCount: number,
    resume: HistorySearchScanCursor | undefined,
    deep: boolean,
    snippetChars: number | undefined,
    signal?: AbortSignal,
    onPartialResultsFound?: (
      newResultsSoFar: HistorySearchResult[],
      totalMatchCount: number
    ) => void
  ): Promise<{
    newResults: HistorySearchResult[];
    complete: boolean;
    cursor: HistorySearchScanCursor;
    addedDedupeKeys: string[];
    cancelled: boolean;
    deepScannedRuns: number;
    totalMatchCount: number;
  }> {
    const matcher = createHistorySearchMatcher(normalizedQuery, regex);
    const hasPersistedLowercaseKey =
      this.hasCurrentSchemaIndex(workspaceFolderPath);
    const documentsDir = this.getDocumentsDir(workspaceFolderPath);

    const shardOrder =
      resume?.shardOrder ??
      (await listDocumentShardEntries(
        documentsDir,
        hasPersistedLowercaseKey ? this.loadedManifest?.indexedRuns : undefined
      ));
    // Resuming reuses the retained cursor's dedupe set *by reference* rather
    // than copying it (a copy would cost O(matches so far) on every page of a
    // large result set). That makes every key added here a mutation of the
    // caller's retained snapshot, which is only correct while this call's
    // results are actually kept — a cancelled scan discards its results, so
    // anything it admitted has to come back out of the set (see the rollback
    // below). Leaving them in would suppress those documents as "already
    // seen" when the scan is later resumed, silently dropping real matches
    // from the result set for the rest of the listing's life.
    const seen = resume?.seenDedupeKeys ?? new Set<string>();
    const addedDedupeKeys: string[] = [];
    const priorDocumentsScanned = resume?.documentsScanned ?? 0;
    let documentsScannedThisCall = 0;
    let deepScannedRuns = 0;
    const resolveWorkflowName =
      this.createWorkflowNameResolver(workspaceFolderPath);
    const isTestLineage = this.createTestLineageResolver(workspaceFolderPath);

    const newResults: HistorySearchResult[] = [];
    let totalMatchCount = alreadyCollectedCount;
    let groupBuffer: ProjectedHistorySearchMatch[] = [];

    const finalizeGroup = (): void => {
      groupBuffer.sort(
        (left, right) =>
          right.timestampMs - left.timestampMs || right.sequence - left.sequence
      );
      for (const match of groupBuffer) {
        if (seen.has(match.dedupeKey)) {
          continue;
        }
        seen.add(match.dedupeKey);
        addedDedupeKeys.push(match.dedupeKey);
        totalMatchCount += 1;
        if (newResults.length < retainedResultCount) {
          newResults.push(match.result);
        }
      }
      groupBuffer = [];
    };

    let index = resume?.nextShardIndex ?? 0;
    let currentGroupStartedAt: number | undefined;
    let cancelled = false;
    let stoppedEarly = false;
    let admissionsCommitted = false;

    try {
      for (; index < shardOrder.length; index++) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }

        // The deep pass is deliberately inside this run's existing group buffer:
        // its results must share the indexed pass's ordering, dedupe, early-stop,
        // paging, partial-result, and cancellation semantics.
        const shard = shardOrder[index];
        if (
          currentGroupStartedAt !== undefined &&
          shard.startedAt !== currentGroupStartedAt
        ) {
          const countBeforeGroup = newResults.length;
          finalizeGroup();
          if (onPartialResultsFound && newResults.length > countBeforeGroup) {
            onPartialResultsFound([...newResults], totalMatchCount);
          }
          if (targetCount !== undefined && totalMatchCount >= targetCount) {
            stoppedEarly = true;
            break;
          }
        }
        currentGroupStartedAt = shard.startedAt;

        const consider = async (
          document: HistorySearchDocument
        ): Promise<void> => {
          if (signal?.aborted) {
            throw new HistorySearchCancelledError();
          }
          let match;
          try {
            match = await findHistorySearchMatch(
              matcher,
              document.text,
              signal
            );
          } catch (error) {
            if (error instanceof HistorySearchMatcherCancelledError) {
              throw new HistorySearchCancelledError();
            }
            throw error;
          }
          if (match === undefined || !matchesFilters(document, filters)) {
            return;
          }
          // A Test run (I4) is reached from its inline workflow's run panel,
          // not by searching history; an exact key still opens it.
          if (await isTestLineage(document.workflowKey)) {
            return;
          }
          const projected = projectHistorySearchResult(
            document,
            match,
            snippetChars
          );
          const result = {
            ...projected,
            workflowName: await resolveWorkflowName(projected.workflowKey),
          };
          groupBuffer.push({
            result,
            dedupeKey: getHistorySearchDocumentDedupeKey(document, result),
            timestampMs: document.timestampMs,
            sequence: document.sequence,
          });
        };

        const cachedDocuments = this.documentCache.get(shard.shardName);
        if (cachedDocuments) {
          documentsScannedThisCall += cachedDocuments.length;
          for (const document of cachedDocuments) {
            await consider(document);
          }
        } else if (this.documentCache.wouldRetain(shard.startedAt)) {
          // Worth a full, unfiltered parse so every document in this run can be
          // retained for future queries, not just today's candidates.
          const shardRead = await readShardDocuments(
            documentsDir,
            shard.shardName,
            signal
          );
          documentsScannedThisCall += shardRead.documents.length;
          for (const document of shardRead.documents) {
            await consider(document);
          }
          if (shardRead.complete) {
            this.documentCache.set(
              shard.shardName,
              shard.startedAt,
              shardRead.documents
            );
          }
        } else {
          for await (const document of streamHistorySearchDocuments(
            documentsDir,
            matcher,
            {
              hasPersistedLowercaseKey,
              resolvedShardOrder: [shard.shardName],
            },
            () => {
              documentsScannedThisCall += 1;
            },
            signal
          )) {
            await consider(document);
          }
        }

        if (
          deep &&
          shard.manifestPath !== undefined &&
          shard.overCapCandidateCount !== 0
        ) {
          deepScannedRuns += 1;
          for await (const document of scanHistoryRunDeep(
            workspaceFolderPath,
            shard.manifestPath,
            matcher,
            resolveWorkflowName,
            signal
          )) {
            await consider(document);
          }
        }
        // The generator returns early (without throwing) on cancellation, so a
        // partial shard scan looks like a legitimate — if incomplete — result
        // unless checked for here.
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
      }
      if (!cancelled && !stoppedEarly) {
        // Reached the true end of the index: fold in the trailing group before
        // committing admissions, so failures here still roll them back.
        finalizeGroup();
      }
      if (!cancelled) {
        admissionsCommitted = true;
      }
    } catch (error) {
      if (error instanceof HistorySearchCancelledError) {
        cancelled = true;
      } else {
        throw error;
      }
    } finally {
      if (!admissionsCommitted) {
        // A resumed scan shares this set with its retained cursor. Anything
        // admitted by an aborted/failed call must be removed before reuse.
        for (const key of addedDedupeKeys) {
          seen.delete(key);
        }
      }
    }

    const cursor: HistorySearchScanCursor = {
      shardOrder,
      nextShardIndex: index,
      seenDedupeKeys: seen,
      documentsScanned: priorDocumentsScanned + documentsScannedThisCall,
    };
    if (cancelled) {
      disposeHistorySearchMatcher(matcher);
      return {
        newResults: [],
        complete: false,
        cursor,
        addedDedupeKeys,
        cancelled: true,
        deepScannedRuns,
        totalMatchCount: alreadyCollectedCount,
      };
    }
    const result = {
      newResults,
      complete: !stoppedEarly,
      cursor,
      addedDedupeKeys,
      cancelled: false,
      deepScannedRuns,
      totalMatchCount,
    };
    disposeHistorySearchMatcher(matcher);
    return result;
  }

  /**
   * A workflow-name resolver for one scan, memoized across the runs it visits.
   * Runs of the same lineage cluster heavily in a recency-ordered scan, and a
   * deep query can visit every run in the history, so resolving per run would
   * re-read the same handful of descriptors hundreds of times. Scoped to the
   * scan rather than the service so a renamed lineage shows its new name on
   * the next query instead of being pinned for the process's life.
   */
  private createWorkflowNameResolver(
    workspaceFolderPath: string
  ): HistoryWorkflowNameResolver {
    const cache = new Map<WorkflowKey, string>();
    return async (workflowKey) => {
      const cached = cache.get(workflowKey);
      if (cached !== undefined) {
        return cached;
      }
      const workflowName = await this.lineageRepository.readWorkflowDisplayName(
        workspaceFolderPath,
        workflowKey
      );
      cache.set(workflowKey, workflowName);
      return workflowName;
    };
  }

  /**
   * Whether a lineage is a Test run's (`testRunOf`), memoized for one scan for
   * the same reason as {@link createWorkflowNameResolver}.
   */
  private createTestLineageResolver(
    workspaceFolderPath: string
  ): (workflowKey: WorkflowKey) => Promise<boolean> {
    const cache = new Map<WorkflowKey, boolean>();
    return async (workflowKey) => {
      const cached = cache.get(workflowKey);
      if (cached !== undefined) return cached;
      const descriptor = await this.lineageRepository.tryReadDescriptor(
        workspaceFolderPath,
        workflowKey
      );
      const isTest = descriptor?.testRunOf !== undefined;
      cache.set(workflowKey, isTest);
      return isTest;
    };
  }

  /**
   * Whether the on-disk index this workspace is about to be scanned from is
   * known to be at the current schema. Only then do its shards carry the
   * serialized lowercase key; a search running beside a schema-upgrading
   * rebuild streams the pre-swap shards, which do not.
   */
  private hasCurrentSchemaIndex(workspaceFolderPath: string): boolean {
    return (
      this.loadedWorkspacePath === workspaceFolderPath &&
      this.loadedManifest !== undefined
    );
  }

  private buildPageResponse(
    normalizedQuery: string,
    results: HistorySearchResult[],
    offset: number,
    limit: number,
    complete: boolean,
    totalCount: number = results.length,
    indexState: HistorySearchResponse["indexState"] = this.rebuildPromise
      ? HISTORY_SEARCH_INDEX_STATES.BUILDING
      : HISTORY_SEARCH_INDEX_STATES.READY
  ): HistorySearchResponse {
    const page = results.slice(offset, offset + limit);
    return {
      query: normalizedQuery,
      offset,
      results: page,
      totalCount,
      countState: complete
        ? HISTORY_SEARCH_COUNT_STATES.EXACT
        : HISTORY_SEARCH_COUNT_STATES.AT_LEAST,
      // An incomplete scan always stopped because it filled the page, so
      // there is more to find whether or not it's in the retained prefix yet
      // — optimistic, the same convention `HistorySearchService`'s disk-scan
      // fallback already uses for an unknown total.
      hasMore: complete ? offset + page.length < totalCount : true,
      indexState,
    };
  }

  enqueueWorkspaceRefresh(
    workspaceFolderPath: string
  ): Promise<RefreshOutcome> {
    // A workflow completing appends many history events in quick succession.
    // Without coalescing, each append would kick off (and we would previously
    // even await) a full index rebuild. Instead, if a rebuild is already
    // running, just flag that one more pass is needed once it finishes.
    if (this.rebuildPromise) {
      this.rebuildQueued = true;
      Log.debug(
        "[HistorySearchIndexService] refresh already in progress; coalescing into current pass"
      );
      return this.rebuildPromise;
    }

    const refreshStart = Date.now();
    this.lastRefreshOutcome = undefined;
    let passCount = 0;
    this.rebuildPromise = (async () => {
      try {
        do {
          this.rebuildQueued = false;
          passCount += 1;
          const passStart = Date.now();
          await this.rebuild(workspaceFolderPath, {
            waitForLiveLock: true,
          });
          Log.debug(
            `[HistorySearchIndexService] refresh pass ${passCount} complete: durationMs=${Date.now() - passStart} requeued=${this.rebuildQueued}`
          );
        } while (this.rebuildQueued);
        Log.info(
          `[HistorySearchIndexService] refresh finished: passes=${passCount} totalMs=${Date.now() - refreshStart}`
        );
      } catch (error) {
        Log.warn(
          `[HistorySearchIndexService] Failed to refresh index after ${passCount} pass(es), ${Date.now() - refreshStart}ms: ${getErrorMessage(error)}`
        );
        return { failed: true, error };
      } finally {
        this.rebuildPromise = undefined;
      }
      return { failed: false };
    })();
    // Retain the result for a dashboard search that joins just after a
    // very short refresh has already settled.
    void this.rebuildPromise.then((outcome) => {
      this.lastRefreshOutcome = outcome;
    });
    return this.rebuildPromise;
  }

  /** Join the current refresh without marking another pass as queued. */
  waitForActiveRefresh(): Promise<RefreshOutcome> {
    return (
      this.rebuildPromise ??
      Promise.resolve(this.lastRefreshOutcome ?? { failed: false })
    );
  }

  private async ensureReady(
    workspaceFolderPath: string,
    onRebuildProgress?: IndexRebuildProgressCallback,
    allowRebuild = true,
    signal?: AbortSignal,
    waitForLiveLock = false,
    rebuildInBackground = false
  ): Promise<HistorySearchResponse["indexState"]> {
    if (signal?.aborted) {
      throw new HistorySearchCancelledError();
    }
    await this.loadIfPossible(workspaceFolderPath);
    if (signal?.aborted) {
      throw new HistorySearchCancelledError();
    }
    if (
      this.loadedWorkspacePath === workspaceFolderPath &&
      this.loadedManifest
    ) {
      const freshnessStart = Date.now();
      const fresh = await this.isManifestFresh(
        workspaceFolderPath,
        this.loadedManifest
      );
      if (signal?.aborted) {
        throw new HistorySearchCancelledError();
      }
      Log.debug(
        `[HistorySearchIndexService] freshness check: fresh=${fresh} durationMs=${Date.now() - freshnessStart}`
      );
      if (fresh) {
        return HISTORY_SEARCH_INDEX_STATES.READY;
      }
    }

    if (!allowRebuild) {
      Log.info(
        "[HistorySearchIndexService] index missing or stale; searching without synchronous rebuild"
      );
      if (rebuildInBackground) {
        if (!this.rebuildPromise) {
          void this.enqueueWorkspaceRefresh(workspaceFolderPath);
        }
      }
      return HISTORY_SEARCH_INDEX_STATES.BUILDING;
    }

    Log.info(
      "[HistorySearchIndexService] index missing or stale; triggering synchronous rebuild before search"
    );
    const rebuildStart = Date.now();
    await this.rebuild(workspaceFolderPath, {
      onProgress: onRebuildProgress,
      signal,
      waitForLiveLock,
    });
    Log.info(
      `[HistorySearchIndexService] synchronous rebuild for search complete: durationMs=${Date.now() - rebuildStart}`
    );
    return HISTORY_SEARCH_INDEX_STATES.READY;
  }

  private async loadIfPossible(workspaceFolderPath: string): Promise<void> {
    if (
      this.loadedWorkspacePath === workspaceFolderPath &&
      this.loadedManifest
    ) {
      return;
    }

    const loadStart = Date.now();
    try {
      const manifest = await this.readIndexManifest(workspaceFolderPath);
      if (manifest.schemaVersion !== INDEX_SCHEMA_VERSION) {
        Log.info(
          `[HistorySearchIndexService] on-disk index schema mismatch (found ${manifest.schemaVersion}, expected ${INDEX_SCHEMA_VERSION}); will rebuild`
        );
        this.dropLoadedIndex();
        return;
      }
      this.loadedWorkspacePath = workspaceFolderPath;
      this.loadedManifest = manifest;
      Log.debug(
        `[HistorySearchIndexService] loaded index manifest from disk: indexedRuns=${Object.keys(manifest.indexedRuns).length} durationMs=${Date.now() - loadStart}`
      );
    } catch (error) {
      const code = getErrnoCode(error);
      if (code !== NODE_ERROR_CODES.ENOENT) {
        Log.warn(
          `[HistorySearchIndexService] Failed to load search index: ${getErrorMessage(error)}`
        );
      } else {
        Log.debug(
          "[HistorySearchIndexService] no on-disk index found; will rebuild"
        );
      }
      this.dropLoadedIndex();
    }
  }

  private dropLoadedIndex(): void {
    this.loadedWorkspacePath = undefined;
    this.loadedManifest = undefined;
    this.dropSnapshots();
  }

  private async rebuild(
    workspaceFolderPath: string,
    options: {
      onProgress?: IndexRebuildProgressCallback;
      signal?: AbortSignal;
      waitForLiveLock?: boolean;
    }
  ): Promise<void> {
    const previousManifest = this.loadedManifest;
    const indexDir = this.getIndexDir(workspaceFolderPath);
    await fs.promises.mkdir(indexDir, { recursive: true });

    const data: HistorySearchRebuildWorkerData = {
      workspaceFolderPath,
      runHistoryLocation: getFrozenRunHistoryLocation(),
      logFilePath: Log.getLogFilePath(),
      waitForLiveLock: options.waitForLiveLock,
    };
    const worker = new Worker(this.getWorkerScriptPath(), {
      workerData: data,
      resourceLimits: {
        maxOldGenerationSizeMb: REBUILD_WORKER_MAX_OLD_GENERATION_MB,
      },
    });
    try {
      const result = await this.waitForWorker(
        worker,
        options.onProgress,
        options.signal
      );
      if (result.freshnessReason) {
        Log.debug(
          `[HistorySearchIndexService] freshness check stale: ${result.freshnessReason}`
        );
      }

      if (result.skipped) {
        this.dropLoadedIndex();
        await this.loadIfPossible(workspaceFolderPath);
        this.clearDocumentCacheIfManifestChanged(
          previousManifest,
          this.loadedManifest
        );
        Log.info(
          "[HistorySearchIndexService] rebuild skipped: on-disk index already fresh"
        );
        return;
      }
      if (result.fullRebuild) {
        this.documentCache.clear();
      } else if (result.invalidatedShardNames) {
        for (const shardName of result.invalidatedShardNames) {
          this.documentCache.invalidate(shardName);
        }
      }
      this.dropLoadedIndex();
      await this.loadIfPossible(workspaceFolderPath);
      this.clearDocumentCacheIfManifestChanged(
        previousManifest,
        this.loadedManifest
      );
    } finally {
      await worker.terminate();
    }
  }

  private clearDocumentCacheIfManifestChanged(
    previous: HistorySearchIndexManifest | undefined,
    current: HistorySearchIndexManifest | undefined
  ): void {
    if (
      JSON.stringify(previous?.indexedRuns) !==
      JSON.stringify(current?.indexedRuns)
    ) {
      this.documentCache.clear();
    }
  }

  private async isManifestFresh(
    workspaceFolderPath: string,
    manifest: HistorySearchIndexManifest
  ): Promise<boolean> {
    const freshness = await checkHistorySearchIndexFreshness(
      workspaceFolderPath,
      manifest
    );
    if (!freshness.fresh) {
      Log.debug(
        `[HistorySearchIndexService] freshness check stale: ${freshness.reason}`
      );
      return false;
    }
    return true;
  }

  private getWorkerScriptPath(): string {
    const candidates = [
      path.join(__dirname, "..", "..", "historySearchRebuildWorker.js"),
      path.join(__dirname, "historySearchRebuildWorker.js"),
    ];
    const workerPath = findExistingWorkerPath(candidates);
    if (!workerPath) {
      throw new Error(
        `Unable to locate compiled history search rebuild worker; checked ${candidates.join(", ")}`
      );
    }
    return workerPath;
  }

  private async waitForWorker(
    worker: Worker,
    onProgress?: IndexRebuildProgressCallback,
    signal?: AbortSignal
  ): Promise<
    Extract<
      HistorySearchRebuildWorkerMessage,
      { type: typeof HISTORY_SEARCH_REBUILD_MESSAGE_TYPES.SUCCESS }
    >
  > {
    return new Promise((resolve, reject) => {
      let settled = false;
      let startLogged = false;
      const removeAbortListener = (): void => {
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = (): void => {
        fail(new HistorySearchCancelledError());
      };
      const fail = (error: unknown): void => {
        if (!settled) {
          settled = true;
          removeAbortListener();
          reject(error);
        }
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      worker.on("message", (message: HistorySearchRebuildWorkerMessage) => {
        if (settled) {
          return;
        }
        if (message.type === HISTORY_SEARCH_REBUILD_MESSAGE_TYPES.PROGRESS) {
          if (!startLogged) {
            startLogged = true;
            Log.info(
              `[HistorySearchIndexService] rebuild starting: runs=${message.totalRuns} worker=true`
            );
          }
          try {
            onProgress?.(message.processedRuns, message.totalRuns);
          } catch (error) {
            fail(error);
          }
        } else if (
          message.type === HISTORY_SEARCH_REBUILD_MESSAGE_TYPES.SUCCESS
        ) {
          settled = true;
          removeAbortListener();
          resolve(message);
        } else {
          const error = new Error(message.message);
          if (message.stack) {
            error.stack = message.stack;
          }
          fail(error);
        }
      });
      worker.once("error", fail);
      worker.once("exit", (code) => {
        if (!settled && code !== 0) {
          fail(
            new Error(`History search rebuild worker exited with code ${code}`)
          );
        } else if (!settled) {
          fail(
            new Error("History search rebuild worker exited without a result")
          );
        }
      });
    });
  }

  private async readIndexManifest(
    workspaceFolderPath: string
  ): Promise<HistorySearchIndexManifest> {
    return JSON.parse(
      await fs.promises.readFile(
        this.getIndexManifestPath(workspaceFolderPath),
        "utf8"
      )
    ) as HistorySearchIndexManifest;
  }

  private getSnapshotKey(
    workspaceFolderPath: string,
    query: string,
    filters: HistorySearchFilters | undefined,
    deep: boolean,
    regex: boolean,
    snippetChars: number | undefined
  ): string {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          workspaceFolderPath,
          query: normalizeHistorySearchQueryKey(query, regex),
          filters: normalizeHistorySearchFilters(filters),
          deep,
          regex,
          snippetChars,
        })
      )
      .digest("hex");
  }

  private getIndexDir(workspaceFolderPath: string): string {
    return getSearchIndexDir(
      workspaceFolderPath,
      getFrozenRunHistoryLocation()
    );
  }

  private getIndexManifestPath(workspaceFolderPath: string): string {
    return path.join(this.getIndexDir(workspaceFolderPath), MANIFEST_FILE_NAME);
  }

  private getDocumentsDir(workspaceFolderPath: string): string {
    return path.join(this.getIndexDir(workspaceFolderPath), DOCUMENTS_DIR_NAME);
  }

  private emptyResponse(
    query: string,
    indexState: HistorySearchResponse["indexState"]
  ): HistorySearchResponse {
    return {
      query,
      offset: 0,
      results: [],
      totalCount: 0,
      countState: HISTORY_SEARCH_COUNT_STATES.EXACT,
      hasMore: false,
      indexState,
    };
  }
}
