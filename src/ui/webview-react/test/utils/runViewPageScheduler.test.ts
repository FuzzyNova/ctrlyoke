import { describe, expect, it } from "vitest";
import {
  countStubsInViewport,
  planPageRequest,
  SCROLL_DIRECTIONS,
  type PageRequestPlanInput,
  type UnloadedStubSpan,
} from "@utils/runViewPageScheduler";

// Ten stub rows of 100px, one page per row, at 0..1000.
const stubs: UnloadedStubSpan[] = Array.from({ length: 10 }, (_, i) => ({
  pageId: `p${i}`,
  start: i * 100,
  end: i * 100 + 100,
}));

function plan(overrides: Partial<PageRequestPlanInput> = {}) {
  return planPageRequest({
    stubs,
    viewportStart: 400,
    viewportEnd: 600,
    direction: null,
    seeking: false,
    jump: null,
    marginPx: 200,
    isExcluded: () => false,
    pageBytes: () => 100,
    maxRequestBytes: 1000,
    ...overrides,
  });
}

describe("planPageRequest", () => {
  it("asks for the viewport pages first, then one page past each edge at rest", () => {
    expect(plan().pageIds).toEqual(["p4", "p5", "p6", "p3"]);
  });

  it("prefetches only in the scroll direction and within the margin", () => {
    // Margin 200px: pages starting up to 200px past the viewport edge qualify.
    expect(plan({ direction: SCROLL_DIRECTIONS.DOWN }).pageIds).toEqual([
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
    ]);
    expect(plan({ direction: SCROLL_DIRECTIONS.UP }).pageIds).toEqual([
      "p4",
      "p5",
      "p3",
      "p2",
      "p1",
    ]);
  });

  it("skips excluded pages when picking edge pages", () => {
    const excluded = new Set(["p6", "p3"]);
    const result = plan({ isExcluded: (id) => excluded.has(id) });
    expect(result.pageIds).toEqual(["p4", "p5", "p7", "p2"]);
  });

  it("at rest, never reaches past the margin for an edge page", () => {
    // Found on the dev host: with the nearest edge pages resident, an
    // unbounded "next unloaded page" walked the whole run, page by page,
    // until eviction dropped the farthest one and the walk asked for it
    // again, forever.
    const excluded = new Set(["p6", "p7", "p3", "p2"]);
    const result = plan({
      marginPx: 100,
      isExcluded: (id) => excluded.has(id),
    });
    expect(result.pageIds).toEqual(["p4", "p5"]);
  });

  it("sends nothing while seeking, and nothing without stubs", () => {
    expect(plan({ seeking: true }).pageIds).toEqual([]);
    expect(plan({ stubs: [] }).pageIds).toEqual([]);
  });

  it("puts a jump target ahead of the viewport pages", () => {
    const result = plan({ jump: { start: 800, end: 900 } });
    expect(result.jumpPageIds).toEqual(["p8"]);
    expect(result.pageIds.slice(0, 4)).toEqual(["p8", "p4", "p5", "p6"]);
  });

  it("caps a request by page bytes but always includes the first page", () => {
    expect(plan({ maxRequestBytes: 250 }).pageIds).toEqual(["p4", "p5"]);
    expect(
      plan({ maxRequestBytes: 50, pageBytes: () => 5000 }).pageIds
    ).toEqual(["p4"]);
  });

  it("requests a page shared by several rows once", () => {
    const shared = [
      { pageId: "x", start: 400, end: 500 },
      { pageId: "x", start: 500, end: 600 },
    ];
    expect(plan({ stubs: shared }).pageIds).toEqual(["x"]);
  });
});

describe("countStubsInViewport", () => {
  it("counts the unloaded stub rows overlapping the viewport", () => {
    const stubs = [
      { pageId: "a", start: 0, end: 100 },
      { pageId: "b", start: 100, end: 200 },
      { pageId: "c", start: 200, end: 300 },
    ];
    expect(countStubsInViewport(stubs, 150, 250)).toBe(2);
    expect(countStubsInViewport(stubs, 300, 400)).toBe(0);
    expect(countStubsInViewport([], 0, 100)).toBe(0);
  });
});
