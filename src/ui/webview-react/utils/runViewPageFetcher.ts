/**
 * Request state for fetching the bodies of a paged run view
 * (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Fetching and prefetch").
 *
 * One request is in flight at a time. Every `update` re-plans from scratch
 * (`planPageRequest`), so there is no queue to cancel: a jump simply plans its
 * target's pages first, and may retire an in-flight prefetch that does not
 * cover them. An unanswered request times out, is retried once, and then its
 * pages are given up on until the next `RUN_VIEW_LOADED` resets the fetcher.
 */
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type { LoadRunViewPagesMessage } from "@root/types/WebviewMessageTypes";
import type { RunViewPages } from "@root/utils/RunViewPagedHistory";
import {
  RUN_VIEW_PAGE_REQUEST_MAX_ATTEMPTS,
  RUN_VIEW_PAGE_REQUEST_MAX_BYTES,
  RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS,
  RUN_VIEW_PREFETCH_MARGIN_VIEWPORTS,
} from "@root/utils/RunViewPaging";
import {
  useRunViewPagesStore,
  type RunViewPagesStore,
} from "@store/runViewPagesStore";
import { WebviewLog } from "@utils/logger";
import {
  planPageRequest,
  type ScrollDirection,
  type UnloadedStubSpan,
} from "./runViewPageScheduler";

export interface RunViewFetchView {
  stubs: readonly UnloadedStubSpan[];
  viewportStart: number;
  viewportEnd: number;
  direction: ScrollDirection | null;
  seeking: boolean;
  jump: { start: number; end: number } | null;
}

interface InFlightRequest {
  requestId: string;
  pageIds: string[];
  attempt: number;
  sentAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/** An on-demand load waiting for its pages (see `RunViewPageFetcher.demand`). */
interface DemandWaiter {
  pageIds: string[];
  resolve: (pages: RunViewPages) => void;
  reject: (error: Error) => void;
}

/** Why an on-demand load did not get its pages. */
export class RunViewPageLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RunViewPageLoadError";
  }
}

export class RunViewPageFetcher {
  private readonly waiters = new Set<DemandWaiter>();
  private inFlight: InFlightRequest | null = null;
  private readonly gaveUp = new Set<string>();
  private view: RunViewFetchView | null = null;
  private tableRef: unknown = null;
  private requestCounter = 0;
  private readonly idBase = Date.now().toString(36);
  private readonly unsubscribe: () => void;
  private disposed = false;

  constructor(
    private readonly send: (message: LoadRunViewPagesMessage) => void
  ) {
    this.unsubscribe = useRunViewPagesStore.subscribe((state) =>
      this.onStoreChange(state)
    );
    this.tableRef = useRunViewPagesStore.getState().pageTable;
  }

  /** The viewport, stub spans and scroll state changed: fetch what is now needed. */
  update(view: RunViewFetchView): void {
    this.view = view;
    this.pump();
  }

  /** The scroll view went away (pane unmounted): stop viewport prefetch. */
  clearView(): void {
    this.view = null;
  }

  /**
   * Loads pages on demand for a consumer that needs the bodies now (copy, undo,
   * export). It shares this fetcher's single request channel: demanded pages go
   * ahead of viewport prefetch (preempting a prefetch already on the wire, as a
   * jump does), are sent even while the scroll-seek placeholder is up or no
   * pane is mounted, and use the same timeout and retry. Resolves with the
   * requested pages themselves, captured the moment the last one is resident,
   * so a later eviction cannot take them away mid-read. Rejects when a page
   * cannot be loaded (given up after the retry, unknown to the page table,
   * run view not paged) or when a new run view replaces the page table before
   * every page arrived.
   */
  demand(pageIds: readonly string[]): Promise<RunViewPages> {
    const ids = [...new Set(pageIds)];
    const state = useRunViewPagesStore.getState();
    if (ids.length === 0) return Promise.resolve({});
    if (this.disposed || !state.paged) {
      return Promise.reject(new RunViewPageLoadError("run view is not paged"));
    }
    const unknown = ids.filter((id) => !(id in state.pageTableById));
    if (unknown.length > 0) {
      return Promise.reject(
        new RunViewPageLoadError(`unknown page(s): ${unknown.join(",")}`)
      );
    }
    if (ids.every((id) => id in state.pages)) {
      return Promise.resolve(pickPages(state.pages, ids));
    }
    return new Promise<RunViewPages>((resolve, reject) => {
      // An explicit demand is a fresh attempt for a page earlier given up on.
      for (const id of ids) this.gaveUp.delete(id);
      this.waiters.add({ pageIds: ids, resolve, reject });
      this.pump();
    });
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.retireInFlight();
    this.failWaiters(() => true, "fetcher disposed");
  }

  /** Resolves waiters whose pages are all resident; with `reject`, fails the rest. */
  private settleWaiters(
    state: RunViewPagesStore,
    rejectUnresolved: string | null
  ): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.pageIds.every((id) => id in state.pages)) {
        this.waiters.delete(waiter);
        waiter.resolve(pickPages(state.pages, waiter.pageIds));
      } else if (rejectUnresolved !== null) {
        this.waiters.delete(waiter);
        waiter.reject(new RunViewPageLoadError(rejectUnresolved));
      }
    }
  }

  private failWaiters(
    affects: (waiter: DemandWaiter) => boolean,
    reason: string
  ): void {
    for (const waiter of [...this.waiters]) {
      if (!affects(waiter)) continue;
      this.waiters.delete(waiter);
      waiter.reject(new RunViewPageLoadError(reason));
    }
  }

  /** Demanded pages that are not resident, in demand order. */
  private demandedPageIds(state: RunViewPagesStore): string[] {
    const ids = new Set<string>();
    for (const waiter of this.waiters) {
      for (const id of waiter.pageIds) {
        if (!(id in state.pages)) ids.add(id);
      }
    }
    return [...ids];
  }

  private onStoreChange(state: RunViewPagesStore): void {
    if (this.disposed) return;
    if (state.pageTable !== this.tableRef) {
      // A new RUN_VIEW_LOADED (reload, reconnect, watermark move) replaced the
      // table: whatever was in flight may never be answered.
      this.tableRef = state.pageTable;
      this.reset();
      // Pages that stayed resident across the reload still satisfy a waiter.
      this.settleWaiters(
        state,
        "the run view was replaced before its pages arrived"
      );
      this.pump();
      return;
    }
    this.settleWaiters(state, null);
    const inFlight = this.inFlight;
    if (inFlight && !(inFlight.requestId in state.pendingRequests)) {
      clearTimeout(inFlight.timer);
      this.inFlight = null;
      WebviewLog.info(
        `[RunViewPaging] request ${inFlight.requestId} answered in ` +
          `${Date.now() - inFlight.sentAt}ms pages=${inFlight.pageIds.length} ` +
          `resident=${state.residentBytes}`
      );
      this.pump();
    }
  }

  private reset(): void {
    this.retireInFlight();
    this.gaveUp.clear();
  }

  private retireInFlight(): void {
    const inFlight = this.inFlight;
    if (!inFlight) return;
    clearTimeout(inFlight.timer);
    this.inFlight = null;
    useRunViewPagesStore.getState().settleRequest(inFlight.requestId);
  }

  private pump(): void {
    const view = this.view;
    const state = useRunViewPagesStore.getState();
    if (this.disposed || !state.paged || !state.address) return;

    const pending = new Set<string>();
    for (const ids of Object.values(state.pendingRequests)) {
      for (const id of ids) pending.add(id);
    }
    // On-demand pages first: they ignore the seek state and need no view.
    const demandNeeded = this.demandedPageIds(state).filter(
      (id) => !pending.has(id) && !this.gaveUp.has(id)
    );
    const demandedAll = new Set(this.demandedPageIds(state));

    const plan =
      view && !view.seeking
        ? planPageRequest({
            stubs: view.stubs,
            viewportStart: view.viewportStart,
            viewportEnd: view.viewportEnd,
            direction: view.direction,
            seeking: false,
            jump: view.jump,
            marginPx:
              RUN_VIEW_PREFETCH_MARGIN_VIEWPORTS *
              (view.viewportEnd - view.viewportStart),
            isExcluded: (id) =>
              id in state.pages ||
              pending.has(id) ||
              this.gaveUp.has(id) ||
              !(id in state.pageTableById),
            pageBytes: (id) => state.pageTableById[id]?.bytes ?? 0,
            maxRequestBytes: RUN_VIEW_PAGE_REQUEST_MAX_BYTES,
          })
        : { pageIds: [] as string[], jumpPageIds: [] as string[] };

    if (this.inFlight) {
      const inFlight = this.inFlight;
      // A demand or a jump outranks a prefetch already on the wire: retire it
      // (its pages, if they still arrive, are kept) unless it already serves
      // the demand or covers the jump target.
      const servesDemand = inFlight.pageIds.some((id) => demandedAll.has(id));
      const covers = plan.jumpPageIds.some((id) =>
        inFlight.pageIds.includes(id)
      );
      const outranks =
        (demandNeeded.length > 0 && !servesDemand) ||
        (plan.jumpPageIds.length > 0 && !covers && !servesDemand);
      if (!outranks) return;
      WebviewLog.info(
        `[RunViewPaging] ${demandNeeded.length > 0 ? "demand" : "jump"} ` +
          `preempts request ${inFlight.requestId}`
      );
      this.retireInFlight();
      // The retired pages are no longer pending; plan again without them.
      this.pump();
      return;
    }
    if (demandNeeded.length > 0) {
      this.sendRequest(this.capByBytes(state, demandNeeded), 1);
      return;
    }
    if (plan.pageIds.length === 0) return;
    this.sendRequest(plan.pageIds, 1);
  }

  /** The leading pages that fit the request cap; the first always goes. */
  private capByBytes(state: RunViewPagesStore, pageIds: string[]): string[] {
    const capped: string[] = [];
    let bytes = 0;
    for (const id of pageIds) {
      const size = state.pageTableById[id]?.bytes ?? 0;
      if (capped.length > 0 && bytes + size > RUN_VIEW_PAGE_REQUEST_MAX_BYTES) {
        break;
      }
      capped.push(id);
      bytes += size;
    }
    return capped;
  }

  private sendRequest(pageIds: string[], attempt: number): void {
    const state = useRunViewPagesStore.getState();
    if (!state.address) return;
    const requestId = `rvp-${this.idBase}-${++this.requestCounter}`;
    const bytes = pageIds.reduce(
      (sum, id) => sum + (state.pageTableById[id]?.bytes ?? 0),
      0
    );
    this.inFlight = {
      requestId,
      pageIds,
      attempt,
      sentAt: Date.now(),
      timer: setTimeout(
        () => this.onTimeout(requestId),
        RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS
      ),
    };
    state.markRequested(pageIds, requestId);
    WebviewLog.info(
      `[RunViewPaging] request ${requestId} pages=${pageIds.length} ` +
        `bytes=${bytes} attempt=${attempt}`
    );
    this.send({
      type: MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES,
      address: state.address,
      requestId,
      pageIds,
      nextSequence: state.nextSequence,
    });
  }

  private onTimeout(requestId: string): void {
    const inFlight = this.inFlight;
    if (this.disposed || !inFlight || inFlight.requestId !== requestId) return;
    this.retireInFlight();
    const resident = useRunViewPagesStore.getState().pages;
    const remaining = inFlight.pageIds.filter((id) => !(id in resident));
    if (remaining.length === 0) {
      this.pump();
      return;
    }
    if (inFlight.attempt < RUN_VIEW_PAGE_REQUEST_MAX_ATTEMPTS) {
      WebviewLog.warn(
        `[RunViewPaging] request ${requestId} timed out after ` +
          `${RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS}ms; retrying ${remaining.length} page(s)`
      );
      this.sendRequest(remaining, inFlight.attempt + 1);
      return;
    }
    for (const id of remaining) this.gaveUp.add(id);
    this.failWaiters(
      (waiter) => waiter.pageIds.some((id) => remaining.includes(id)),
      `gave up on page(s) after ${inFlight.attempt} attempts`
    );
    WebviewLog.warn(
      `[RunViewPaging] giving up on ${remaining.length} page(s) after ` +
        `${inFlight.attempt} attempts: ${remaining.join(",")}`
    );
    this.pump();
  }
}

function pickPages(pages: RunViewPages, ids: readonly string[]): RunViewPages {
  const picked: RunViewPages = {};
  for (const id of ids) picked[id] = pages[id];
  return picked;
}
