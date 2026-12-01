/**
 * Request state for fetching the bodies of a paged run view
 * (dev/backlog/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Fetching and prefetch").
 *
 * One request is in flight at a time. Every `update` re-plans from scratch
 * (`planPageRequest`), so there is no queue to cancel: a jump simply plans its
 * target's pages first, and may retire an in-flight prefetch that does not
 * cover them. An unanswered request times out, is retried once, and then its
 * pages are given up on until the next `RUN_VIEW_LOADED` resets the fetcher.
 */
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type { LoadRunViewPagesMessage } from "@root/types/WebviewMessageTypes";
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

export class RunViewPageFetcher {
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

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.retireInFlight();
  }

  private onStoreChange(state: RunViewPagesStore): void {
    if (this.disposed) return;
    if (state.pageTable !== this.tableRef) {
      // A new RUN_VIEW_LOADED (reload, reconnect, watermark move) replaced the
      // table: whatever was in flight may never be answered.
      this.tableRef = state.pageTable;
      this.reset();
      this.pump();
      return;
    }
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
    if (this.disposed || !view || !state.paged || !state.address) return;
    if (view.seeking) return;

    const pending = new Set<string>();
    for (const ids of Object.values(state.pendingRequests)) {
      for (const id of ids) pending.add(id);
    }
    const viewport = view.viewportEnd - view.viewportStart;
    const plan = planPageRequest({
      stubs: view.stubs,
      viewportStart: view.viewportStart,
      viewportEnd: view.viewportEnd,
      direction: view.direction,
      seeking: false,
      jump: view.jump,
      marginPx: RUN_VIEW_PREFETCH_MARGIN_VIEWPORTS * viewport,
      isExcluded: (id) =>
        id in state.pages ||
        pending.has(id) ||
        this.gaveUp.has(id) ||
        !(id in state.pageTableById),
      pageBytes: (id) => state.pageTableById[id]?.bytes ?? 0,
      maxRequestBytes: RUN_VIEW_PAGE_REQUEST_MAX_BYTES,
    });

    if (this.inFlight) {
      // A jump outranks a prefetch already on the wire: retire it (its pages,
      // if they still arrive, are kept) unless it already covers the target.
      const covers = plan.jumpPageIds.some((id) =>
        this.inFlight!.pageIds.includes(id)
      );
      if (plan.jumpPageIds.length === 0 || covers) return;
      WebviewLog.info(
        `[RunViewPaging] jump preempts request ${this.inFlight.requestId}`
      );
      this.retireInFlight();
      // The retired pages are no longer pending; plan again without them.
      this.pump();
      return;
    }
    if (plan.pageIds.length === 0) return;
    this.sendRequest(plan.pageIds, 1);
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
    WebviewLog.warn(
      `[RunViewPaging] giving up on ${remaining.length} page(s) after ` +
        `${inFlight.attempt} attempts: ${remaining.join(",")}`
    );
    this.pump();
  }
}
