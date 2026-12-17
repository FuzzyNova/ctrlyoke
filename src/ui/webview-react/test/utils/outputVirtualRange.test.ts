import { describe, expect, it } from "vitest";
import {
  getAnchoredViewportIndexes,
  mergeIndexRange,
} from "@utils/outputVirtualRange";

/** Rows of 100px each. */
function uniformRows(count: number) {
  return { count, getStart: (index: number) => index * 100 };
}

describe("getAnchoredViewportIndexes", () => {
  it("covers the viewport the anchor will sit in, plus overscan", () => {
    // Anchor row 50 starts at 5000; 250px down the viewport puts its top at
    // 4750, so a 600px viewport spans rows 47 through 53.
    expect(
      getAnchoredViewportIndexes(uniformRows(100), 50, 250, 600, 2)
    ).toEqual({ startIndex: 45, endIndex: 55 });
  });

  it("covers the rows above a tall anchor's top when it sits low in the viewport", () => {
    const starts = [0, 100, 3100, 3200, 3300];
    const rows = { count: starts.length, getStart: (i: number) => starts[i] };
    // Row 1 is 3000px tall and fills the viewport above the anchor (row 2).
    expect(getAnchoredViewportIndexes(rows, 2, 500, 650, 0)).toEqual({
      startIndex: 1,
      endIndex: 3,
    });
  });

  it("clamps to the list", () => {
    expect(getAnchoredViewportIndexes(uniformRows(5), 0, 0, 10_000, 3)).toEqual(
      {
        startIndex: 0,
        endIndex: 4,
      }
    );
  });

  it("returns null for an anchor that is not in the list", () => {
    expect(
      getAnchoredViewportIndexes(uniformRows(5), -1, 0, 600, 0)
    ).toBeNull();
    expect(getAnchoredViewportIndexes(uniformRows(5), 5, 0, 600, 0)).toBeNull();
    expect(getAnchoredViewportIndexes(uniformRows(5), 2, 0, 0, 0)).toBeNull();
  });
});

describe("mergeIndexRange", () => {
  it("adds the range's missing indexes in order", () => {
    expect(mergeIndexRange([0, 1, 2], { startIndex: 5, endIndex: 7 })).toEqual([
      0, 1, 2, 5, 6, 7,
    ]);
    expect(mergeIndexRange([4, 5, 6], { startIndex: 2, endIndex: 5 })).toEqual([
      2, 3, 4, 5, 6,
    ]);
  });

  it("returns the same indexes when the range is already covered", () => {
    expect(
      mergeIndexRange([3, 4, 5, 6], { startIndex: 4, endIndex: 5 })
    ).toEqual([3, 4, 5, 6]);
  });
});
