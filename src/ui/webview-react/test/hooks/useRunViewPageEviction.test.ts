import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { RUN_VIEW_RESIDENT_BUDGET_BYTES } from "@root/utils/RunViewPaging";
import type { RunViewPageTableEntry } from "@root/utils/RunViewPagedHistory";
import { useRunViewPageEviction } from "@hooks/useRunViewPageEviction";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { RunViewPageFetcher } from "@utils/runViewPageFetcher";
import type { LoadRunViewPagesMessage } from "@root/types/WebviewMessageTypes";

const ADDRESS: WorkflowViewAddress = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T10-00-00-000Z" as never,
};
const MB = 1024 * 1024;
const PAGE_BYTES = 2 * MB;
const ids = Array.from({ length: 8 }, (_, i) => `p${i}`);
const rowIndicesByPage = new Map(ids.map((id, i) => [id, [i]] as const));

function seed() {
  const pageTable: RunViewPageTableEntry[] = ids.map((id, i) => ({
    id,
    kind: "event" as never,
    firstOrdinal: i,
    lastOrdinal: i,
    bodyCount: 1,
    bytes: PAGE_BYTES,
  }));
  useRunViewPagesStore.getState().applyRunView({
    address: ADDRESS,
    pagedHistory: true,
    nextSequence: 3,
    pageTable,
    initialPages: Object.fromEntries(ids.map((id) => [id, {}])),
  });
}

const resident = () =>
  Object.keys(useRunViewPagesStore.getState().pages).sort();

describe("useRunViewPageEviction", () => {
  beforeEach(() => {
    useRunViewPagesStore.getState().clear();
  });
  afterEach(() => {
    useRunViewPagesStore.getState().clear();
  });

  it("evicts the farthest pages in one store update once over budget", () => {
    expect(8 * PAGE_BYTES).toBeGreaterThan(RUN_VIEW_RESIDENT_BUDGET_BYTES);
    const versions: number[] = [];
    const unsubscribe = useRunViewPagesStore.subscribe((s) =>
      versions.push(s.bodiesVersion)
    );
    seed();
    const before = versions.length;
    renderHook(() =>
      useRunViewPageEviction({
        rowIndicesByPage,
        protectedPageIds: new Set(),
        firstVisibleRow: 0,
        lastVisibleRow: 0,
      })
    );
    unsubscribe();
    // 16 MB resident, 12 MB budget: the two farthest pages go.
    expect(resident()).toEqual(ids.slice(0, 6));
    expect(useRunViewPagesStore.getState().residentBytes).toBe(
      RUN_VIEW_RESIDENT_BUDGET_BYTES
    );
    expect(versions.length - before).toBe(1);
  });

  it("keeps protected pages and stays over budget when nothing else can go", () => {
    seed();
    renderHook(() =>
      useRunViewPageEviction({
        rowIndicesByPage,
        protectedPageIds: new Set(ids),
        firstVisibleRow: 0,
        lastVisibleRow: 0,
      })
    );
    expect(resident()).toEqual(ids);
    expect(useRunViewPagesStore.getState().residentBytes).toBeGreaterThan(
      RUN_VIEW_RESIDENT_BUDGET_BYTES
    );
  });

  it("evicts when the next page arrives", () => {
    seed();
    useRunViewPagesStore.getState().evictPages(["p6", "p7"]);
    const { rerender } = renderHook(() =>
      useRunViewPageEviction({
        rowIndicesByPage,
        protectedPageIds: new Set(),
        firstVisibleRow: 0,
        lastVisibleRow: 0,
      })
    );
    expect(resident()).toHaveLength(6);
    act(() => {
      useRunViewPagesStore.getState().receivePages({
        requestId: "r",
        address: ADDRESS,
        nextSequence: 3,
        pages: { p7: {} },
      });
    });
    rerender();
    expect(resident()).not.toContain("p7");
    expect(useRunViewPagesStore.getState().residentBytes).toBeLessThanOrEqual(
      RUN_VIEW_RESIDENT_BUDGET_BYTES
    );
  });

  it("leaves an evicted page for the fetcher to request again", () => {
    seed();
    renderHook(() =>
      useRunViewPageEviction({
        rowIndicesByPage,
        protectedPageIds: new Set(),
        firstVisibleRow: 0,
        lastVisibleRow: 0,
      })
    );
    expect(resident()).not.toContain("p7");

    const sent: LoadRunViewPagesMessage[] = [];
    const fetcher = new RunViewPageFetcher((message) => sent.push(message));
    // The user scrolls back down to p7's stub row.
    fetcher.update({
      stubs: [{ pageId: "p7", start: 700, end: 800 }],
      viewportStart: 700,
      viewportEnd: 800,
      direction: null,
      seeking: false,
      jump: null,
    });
    fetcher.dispose();
    expect(sent).toHaveLength(1);
    expect(sent[0].pageIds).toEqual(["p7"]);
  });
});
