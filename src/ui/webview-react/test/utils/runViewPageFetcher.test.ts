import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { LoadRunViewPagesMessage } from "@root/types/WebviewMessageTypes";
import {
  RUN_VIEW_PAGE_BUDGET_BYTES,
  RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS,
} from "@root/utils/RunViewPaging";
import type { RunViewPageTableEntry } from "@root/utils/RunViewPagedHistory";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import {
  RunViewPageFetcher,
  type RunViewFetchView,
} from "@utils/runViewPageFetcher";
import { SCROLL_DIRECTIONS } from "@utils/runViewPageScheduler";

const ADDRESS: WorkflowViewAddress = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T10-00-00-000Z" as never,
};

const PAGE_BYTES = RUN_VIEW_PAGE_BUDGET_BYTES;

// Ten pages of 1 MB, one stub row of 100px each: a request fits two pages.
const table = (): RunViewPageTableEntry[] =>
  Array.from({ length: 10 }, (_, i) => ({
    id: `p${i}`,
    kind: "event" as never,
    firstOrdinal: i,
    lastOrdinal: i,
    bodyCount: 1,
    bytes: PAGE_BYTES,
  }));

const spans = (loaded: Set<string> = new Set()) =>
  Array.from({ length: 10 }, (_, i) => ({
    pageId: `p${i}`,
    start: i * 100,
    end: i * 100 + 100,
  })).filter((s) => !loaded.has(s.pageId));

function view(overrides: Partial<RunViewFetchView> = {}): RunViewFetchView {
  return {
    stubs: spans(),
    viewportStart: 400,
    viewportEnd: 500,
    direction: null,
    seeking: false,
    jump: null,
    ...overrides,
  };
}

function applyTable(nextSequence = 7) {
  useRunViewPagesStore.getState().applyRunView({
    address: ADDRESS,
    pagedHistory: true,
    nextSequence,
    pageTable: table(),
    initialPages: undefined,
  });
}

function answer(message: LoadRunViewPagesMessage) {
  useRunViewPagesStore.getState().receivePages({
    requestId: message.requestId,
    address: ADDRESS,
    nextSequence: message.nextSequence,
    pages: Object.fromEntries(message.pageIds.map((id) => [id, {}])),
  });
}

describe("RunViewPageFetcher", () => {
  let sent: LoadRunViewPagesMessage[];
  let fetcher: RunViewPageFetcher;

  beforeEach(() => {
    vi.useFakeTimers();
    useRunViewPagesStore.getState().clear();
    sent = [];
    applyTable();
    fetcher = new RunViewPageFetcher((message) => sent.push(message));
  });

  afterEach(() => {
    fetcher.dispose();
    useRunViewPagesStore.getState().clear();
    vi.useRealTimers();
  });

  it("requests the viewport page first, with the store's watermark", () => {
    fetcher.update(view());
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES,
      address: ADDRESS,
      nextSequence: 7,
    });
    expect(sent[0].pageIds[0]).toBe("p4");
    expect(sent[0].pageIds.length).toBeLessThanOrEqual(2);
  });

  it("prefetches in the scroll direction within two viewport heights", () => {
    fetcher.update(
      view({ direction: SCROLL_DIRECTIONS.DOWN, stubs: spans(new Set(["p4"])) })
    );
    // Viewport p4 is loaded; the margin is 200px, so p5 and p6 qualify, p7 not.
    expect(sent[0].pageIds).toEqual(["p5", "p6"]);
  });

  it("keeps one request in flight and sends the next on arrival", () => {
    fetcher.update(view({ direction: SCROLL_DIRECTIONS.DOWN }));
    fetcher.update(view({ direction: SCROLL_DIRECTIONS.DOWN }));
    expect(sent).toHaveLength(1);
    answer(sent[0]);
    expect(sent).toHaveLength(2);
    const alreadyAsked = new Set(sent[0].pageIds);
    expect(sent[1].pageIds.some((id) => alreadyAsked.has(id))).toBe(false);
  });

  it("never re-requests resident pages", () => {
    fetcher.update(view());
    answer(sent[0]);
    const resident = new Set(
      Object.keys(useRunViewPagesStore.getState().pages)
    );
    for (const message of sent.slice(1)) {
      expect(message.pageIds.some((id) => resident.has(id))).toBe(false);
    }
  });

  it("sends nothing while seeking and resumes on settle", () => {
    fetcher.update(view({ seeking: true }));
    expect(sent).toHaveLength(0);
    fetcher.update(view({ seeking: false }));
    expect(sent).toHaveLength(1);
    expect(sent[0].pageIds[0]).toBe("p4");
  });

  it("lets a jump preempt a prefetch that does not cover its target", () => {
    fetcher.update(view({ direction: SCROLL_DIRECTIONS.DOWN }));
    expect(sent).toHaveLength(1);
    fetcher.update(
      view({
        direction: SCROLL_DIRECTIONS.DOWN,
        jump: { start: 900, end: 1000 },
      })
    );
    expect(sent).toHaveLength(2);
    expect(sent[1].pageIds[0]).toBe("p9");
    // Only the new request is pending.
    expect(
      Object.keys(useRunViewPagesStore.getState().pendingRequests)
    ).toEqual([sent[1].requestId]);
  });

  it("leaves a request alone when it already covers the jump target", () => {
    fetcher.update(view({ jump: { start: 400, end: 500 } }));
    fetcher.update(view({ jump: { start: 400, end: 500 } }));
    expect(sent).toHaveLength(1);
  });

  it("retries once after a timeout, then gives up on those pages", () => {
    fetcher.update(view());
    const first = sent[0];
    vi.advanceTimersByTime(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS);
    expect(sent).toHaveLength(2);
    expect(sent[1].pageIds).toEqual(first.pageIds);
    expect(sent[1].requestId).not.toBe(first.requestId);
    vi.advanceTimersByTime(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS);
    // Given up on the first pair; the fetcher moves on to other pages only.
    const later = sent.slice(2);
    for (const message of later) {
      expect(message.pageIds.some((id) => first.pageIds.includes(id))).toBe(
        false
      );
    }
    expect(
      sent.filter((m) => m.pageIds.includes(first.pageIds[0]))
    ).toHaveLength(2);
  });

  it("settles a timed-out request so it is not left pending", () => {
    fetcher.update(view());
    const first = sent[0].requestId;
    vi.advanceTimersByTime(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS);
    expect(first in useRunViewPagesStore.getState().pendingRequests).toBe(
      false
    );
  });

  it("resets on a new run view so given-up pages are retried", () => {
    fetcher.update(view());
    const first = sent[0];
    vi.advanceTimersByTime(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS * 2);
    const before = sent.length;
    applyTable(8);
    expect(sent.length).toBeGreaterThan(before);
    const after = sent.slice(before);
    expect(after.some((m) => m.pageIds.includes(first.pageIds[0]))).toBe(true);
    expect(after.every((m) => m.nextSequence === 8)).toBe(true);
  });

  it("sends nothing for an unpaged history", () => {
    useRunViewPagesStore.getState().clear();
    fetcher.update(view());
    expect(sent).toHaveLength(0);
  });

  it("stops after dispose", () => {
    fetcher.update(view());
    fetcher.dispose();
    vi.advanceTimersByTime(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS * 2);
    expect(sent).toHaveLength(1);
  });
});
