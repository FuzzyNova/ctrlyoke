import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { LoadRunViewPagesMessage } from "@root/types/WebviewMessageTypes";
import { RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS } from "@root/utils/RunViewPaging";
import type { RunViewPageTableEntry } from "@root/utils/RunViewPagedHistory";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import {
  RunViewPageFetcher,
  RunViewPageLoadError,
} from "@utils/runViewPageFetcher";
import {
  loadRunViewPages,
  resetSharedRunViewPageFetcherForTests,
} from "@utils/runViewPageLoader";

const ADDRESS: WorkflowViewAddress = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T10-00-00-000Z" as never,
};

const table = (): RunViewPageTableEntry[] =>
  Array.from({ length: 6 }, (_, i) => ({
    id: `p${i}`,
    kind: "event" as never,
    firstOrdinal: i,
    lastOrdinal: i,
    bodyCount: 1,
    bytes: 1000,
  }));

function applyTable(initial: string[] = []) {
  useRunViewPagesStore.getState().applyRunView({
    address: ADDRESS,
    pagedHistory: true,
    nextSequence: 3,
    pageTable: table(),
    initialPages: Object.fromEntries(initial.map((id) => [id, { b: { id } }])),
  });
}

function answer(message: LoadRunViewPagesMessage) {
  useRunViewPagesStore.getState().receivePages({
    requestId: message.requestId,
    address: ADDRESS,
    nextSequence: message.nextSequence,
    pages: Object.fromEntries(
      message.pageIds.map((id) => [id, { b: { id } }])
    ),
  });
}

describe("RunViewPageFetcher.demand", () => {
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

  it("resolves at once for resident pages without a request", async () => {
    applyTable(["p1", "p2"]);
    const pages = await fetcher.demand(["p1", "p2"]);
    expect(Object.keys(pages).sort()).toEqual(["p1", "p2"]);
    expect(sent).toHaveLength(0);
  });

  it("resolves an empty demand without a request", async () => {
    await expect(fetcher.demand([])).resolves.toEqual({});
    expect(sent).toHaveLength(0);
  });

  it("batches the demanded pages into one request, with no view mounted", async () => {
    const loading = fetcher.demand(["p1", "p4", "p1"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES,
      pageIds: ["p1", "p4"],
      nextSequence: 3,
    });
    answer(sent[0]);
    const pages = await loading;
    expect(Object.keys(pages).sort()).toEqual(["p1", "p4"]);
  });

  it("sends while the scroll-seek placeholder is up", async () => {
    fetcher.update({
      stubs: [],
      viewportStart: 0,
      viewportEnd: 100,
      direction: null,
      seeking: true,
      jump: null,
    });
    const loading = fetcher.demand(["p2"]);
    expect(sent).toHaveLength(1);
    answer(sent[0]);
    await loading;
  });

  it("keeps the one-request-in-flight rule and preempts a prefetch", async () => {
    fetcher.update({
      stubs: [{ pageId: "p0", start: 0, end: 100 }],
      viewportStart: 0,
      viewportEnd: 100,
      direction: null,
      seeking: false,
      jump: null,
    });
    expect(sent.map((m) => m.pageIds)).toEqual([["p0"]]);
    const loading = fetcher.demand(["p3"]);
    expect(sent.map((m) => m.pageIds)).toEqual([["p0"], ["p3"]]);
    // A second demand waits for the demand already on the wire.
    const second = fetcher.demand(["p5"]);
    expect(sent).toHaveLength(2);
    answer(sent[1]);
    await loading;
    expect(sent[2].pageIds).toEqual(["p5"]);
    answer(sent[2]);
    await second;
  });

  it("returns the pages themselves, so eviction cannot take them mid-read", async () => {
    const loading = fetcher.demand(["p1"]);
    answer(sent[0]);
    const pages = await loading;
    useRunViewPagesStore.getState().evictPages(["p1"]);
    expect(pages.p1).toEqual({ b: { id: "p1" } });
    expect(useRunViewPagesStore.getState().pages.p1).toBeUndefined();
  });

  it("rejects when the page table is replaced before the pages arrive", async () => {
    const loading = fetcher.demand(["p1"]);
    const rejected = expect(loading).rejects.toBeInstanceOf(
      RunViewPageLoadError
    );
    applyTable();
    await rejected;
  });

  it("rejects on an address change", async () => {
    const loading = fetcher.demand(["p1"]);
    const rejected = expect(loading).rejects.toBeInstanceOf(
      RunViewPageLoadError
    );
    useRunViewPagesStore.getState().clear();
    await rejected;
  });

  it("retries once, then rejects on give-up", async () => {
    const loading = fetcher.demand(["p2"]);
    const rejected = expect(loading).rejects.toThrow(/gave up/);
    await vi.advanceTimersByTimeAsync(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS);
    await rejected;
    // A later demand is a fresh attempt.
    const again = fetcher.demand(["p2"]);
    expect(sent).toHaveLength(3);
    answer(sent[2]);
    await again;
  });

  it("rejects an unknown page and an unpaged run view", async () => {
    await expect(fetcher.demand(["nope"])).rejects.toBeInstanceOf(
      RunViewPageLoadError
    );
    useRunViewPagesStore.getState().clear();
    await expect(fetcher.demand(["p1"])).rejects.toBeInstanceOf(
      RunViewPageLoadError
    );
  });
});

describe("loadRunViewPages (shared fetcher)", () => {
  beforeEach(() => {
    resetSharedRunViewPageFetcherForTests();
    useRunViewPagesStore.getState().clear();
    vi.mocked(window.vscodeApi!.postMessage).mockClear();
  });

  afterEach(() => {
    resetSharedRunViewPageFetcherForTests();
    useRunViewPagesStore.getState().clear();
  });

  it("requests through the webview API without any pane mounted", async () => {
    applyTable();
    const loading = loadRunViewPages(["p3"]);
    const request = vi
      .mocked(window.vscodeApi!.postMessage)
      .mock.calls.map(([message]) => message as LoadRunViewPagesMessage)
      .find((message) => message.type === MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES);
    expect(request?.pageIds).toEqual(["p3"]);
    answer(request!);
    expect(Object.keys(await loading)).toEqual(["p3"]);
  });
});
