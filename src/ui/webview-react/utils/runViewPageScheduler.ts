/**
 * Decides which pages of a paged run view to ask for next
 * (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Fetching and prefetch").
 * Pure: the fetcher (`runViewPageFetcher.ts`) owns request state and I/O.
 */

/** A stub row whose body page is not resident, in row order, with its layout span. */
export interface UnloadedStubSpan {
  pageId: string;
  start: number;
  end: number;
}

export const SCROLL_DIRECTIONS = { UP: "up", DOWN: "down" } as const;
export type ScrollDirection =
  (typeof SCROLL_DIRECTIONS)[keyof typeof SCROLL_DIRECTIONS];

export interface PageRequestPlanInput {
  /** Unloaded stub rows in row (and so ascending `start`) order. */
  stubs: readonly UnloadedStubSpan[];
  viewportStart: number;
  viewportEnd: number;
  /** Direction of the current scroll; null when scrolling has stopped. */
  direction: ScrollDirection | null;
  /** The scroll-seek placeholder is active: send nothing. */
  seeking: boolean;
  /** Where a navigation (minimap, find, deep link) is taking the pane. */
  jump: { start: number; end: number } | null;
  /** How far from the viewport a page may be and still be prefetched. */
  marginPx: number;
  /** Resident, pending or given-up pages, which are never requested. */
  isExcluded: (pageId: string) => boolean;
  pageBytes: (pageId: string) => number;
  maxRequestBytes: number;
}

export interface PageRequestPlan {
  /** Pages to request, most urgent first, within the byte cap. */
  pageIds: string[];
  /** The jump target's pages (all of them, ignoring the cap). */
  jumpPageIds: string[];
}

const EMPTY_PLAN: PageRequestPlan = { pageIds: [], jumpPageIds: [] };

function overlaps(span: UnloadedStubSpan, start: number, end: number): boolean {
  return span.end > start && span.start < end;
}

export function planPageRequest(input: PageRequestPlanInput): PageRequestPlan {
  if (input.seeking || input.stubs.length === 0) return EMPTY_PLAN;
  const { stubs, viewportStart: vs, viewportEnd: ve } = input;

  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (stub: UnloadedStubSpan): boolean => {
    if (seen.has(stub.pageId) || input.isExcluded(stub.pageId)) return false;
    seen.add(stub.pageId);
    ordered.push(stub.pageId);
    return true;
  };

  // 1. The jump target, then 2. what is on screen.
  if (input.jump) {
    for (const stub of stubs) {
      if (overlaps(stub, input.jump.start, input.jump.end)) add(stub);
    }
  }
  const jumpPageIds = [...ordered];
  for (const stub of stubs) {
    if (overlaps(stub, vs, ve)) add(stub);
  }

  // 3. Beyond the viewport: in the scroll direction within the margin, nearest
  // first; at rest, one page past each edge, within the margin.
  const below = stubs.filter((stub) => stub.start >= ve);
  const above = stubs.filter((stub) => stub.end <= vs).reverse();
  if (input.direction === SCROLL_DIRECTIONS.DOWN) {
    for (const stub of below) {
      if (stub.start - ve > input.marginPx) break;
      add(stub);
    }
  } else if (input.direction === SCROLL_DIRECTIONS.UP) {
    for (const stub of above) {
      if (vs - stub.end > input.marginPx) break;
      add(stub);
    }
  } else {
    // Bounded by the margin too: "the nearest unloaded page" with no bound
    // walks the whole run one arrival at a time, and once eviction starts it
    // re-requests the page it just dropped, forever.
    for (const stub of below) {
      if (stub.start - ve > input.marginPx) break;
      if (add(stub)) break;
    }
    for (const stub of above) {
      if (vs - stub.end > input.marginPx) break;
      if (add(stub)) break;
    }
  }

  // Batch under the byte cap; the first page always goes, however large.
  const pageIds: string[] = [];
  let bytes = 0;
  for (const pageId of ordered) {
    const size = input.pageBytes(pageId);
    if (pageIds.length > 0 && bytes + size > input.maxRequestBytes) break;
    pageIds.push(pageId);
    bytes += size;
  }
  return { pageIds, jumpPageIds };
}

/** How many unloaded stub rows overlap the viewport (the "still loading at rest" count). */
export function countStubsInViewport(
  stubs: readonly UnloadedStubSpan[],
  viewportStart: number,
  viewportEnd: number
): number {
  let count = 0;
  for (const stub of stubs) {
    if (overlaps(stub, viewportStart, viewportEnd)) count++;
  }
  return count;
}
