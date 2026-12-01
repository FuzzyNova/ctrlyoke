import { describe, expect, it } from "vitest";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type { OutputRenderRow } from "@utils/outputRows";
import {
  collectProtectedPageIds,
  isRowInLiveStep,
  isRowUserExpanded,
  pageRowDistance,
  planPageEviction,
  type PageEvictionInput,
  type RowExpansionStates,
} from "@utils/runViewPageEviction";

const MB = 1024 * 1024;

/** Ten pages of 4 MB, page i holding the stub row at index i. */
function input(overrides: Partial<PageEvictionInput> = {}): PageEvictionInput {
  const ids = Array.from({ length: 10 }, (_, i) => `p${i}`);
  return {
    pageTable: ids.map((id) => ({ id })),
    residentPages: ids.map((id) => ({ id, bytes: 4 * MB })),
    residentBytes: 40 * MB,
    budgetBytes: 12 * MB,
    rowIndicesByPage: new Map(ids.map((id, i) => [id, [i]] as const)),
    firstVisibleRow: 4,
    lastVisibleRow: 4,
    protectedPageIds: new Set(),
    ...overrides,
  };
}

describe("planPageEviction", () => {
  it("does nothing at or under budget", () => {
    const plan = planPageEviction(input({ residentBytes: 12 * MB }));
    expect(plan.evict).toEqual([]);
    expect(plan.overBudget).toBe(false);
  });

  it("evicts the pages farthest from the viewport first, until under budget", () => {
    const plan = planPageEviction(input());
    // 40 MB -> 12 MB frees 28 MB: seven pages. Page 4 and its neighbours stay.
    expect(plan.evict).toHaveLength(7);
    expect(plan.evict[0]).toBe("p9");
    expect(plan.evict.slice(0, 3).sort()).toEqual(["p0", "p8", "p9"]);
    expect(plan.freedBytes).toBe(28 * MB);
    expect(plan.residentAfterBytes).toBe(12 * MB);
    expect(plan.overBudget).toBe(false);
    for (const kept of ["p3", "p4", "p5"]) {
      expect(plan.evict).not.toContain(kept);
    }
  });

  it("evicts in descending distance", () => {
    const plan = planPageEviction(
      input({ firstVisibleRow: 0, lastVisibleRow: 0 })
    );
    expect(plan.evict).toEqual(["p9", "p8", "p7", "p6", "p5", "p4", "p3"]);
  });

  it("never evicts the pages in the viewport or one either side", () => {
    const plan = planPageEviction(
      input({ firstVisibleRow: 4, lastVisibleRow: 5, budgetBytes: 0 })
    );
    expect(plan.evict.sort()).toEqual(["p0", "p1", "p2", "p7", "p8", "p9"]);
    expect(plan.overBudget).toBe(true);
  });

  it("never evicts protected pages and may stay over budget", () => {
    const protectedPageIds = new Set(["p0", "p9", "p8"]);
    const plan = planPageEviction(input({ budgetBytes: 0, protectedPageIds }));
    for (const id of protectedPageIds) expect(plan.evict).not.toContain(id);
    expect(plan.evict.sort()).toEqual(["p1", "p2", "p6", "p7"]);
    expect(plan.residentAfterBytes).toBe(24 * MB);
    expect(plan.overBudget).toBe(true);
  });

  it("stays over budget when only protected pages remain", () => {
    const all = new Set(Array.from({ length: 10 }, (_, i) => `p${i}`));
    const plan = planPageEviction(input({ protectedPageIds: all }));
    expect(plan.evict).toEqual([]);
    expect(plan.overBudget).toBe(true);
  });

  it("evicts nothing without a visible range", () => {
    const plan = planPageEviction(
      input({ firstVisibleRow: -1, lastVisibleRow: -1 })
    );
    expect(plan.evict).toEqual([]);
    expect(plan.overBudget).toBe(true);
  });

  it("evicts resident pages with no stub rows (snapshot pages) first", () => {
    const base = input();
    const plan = planPageEviction({
      ...base,
      pageTable: [...base.pageTable, { id: "s0" }],
      residentPages: [...base.residentPages, { id: "s0", bytes: 4 * MB }],
      residentBytes: 44 * MB,
    });
    expect(plan.evict[0]).toBe("s0");
  });

  it("measures a page by its nearest stub row", () => {
    expect(pageRowDistance([1, 20], 10, 12)).toBe(8);
    expect(pageRowDistance([11], 10, 12)).toBe(0);
    expect(pageRowDistance(undefined, 10, 12)).toBe(Infinity);
  });
});

const TARGET = { kind: FINAL_STEP_PHASES.QUEUE, index: 2 } as const;

function stubRow(
  key: string,
  extra: Record<string, unknown> = {}
): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target: TARGET,
    estimateSize: 80,
    event: { type: CLI_EVENT_TYPES.BASH_COMMAND, data: {} },
    eventIndex: 0,
    rawTextOutput: false,
    hideDiff: false,
    ...extra,
  } as OutputRenderRow;
}

const emptyStates = (): RowExpansionStates => ({
  toolCallExpansionState: new Map(),
  bashExpansionState: new Map(),
  diffExpansionState: new Map(),
  diffCollapseState: new Map(),
});

describe("protected page collection", () => {
  it("protects pages with an expanded tool call, bash or diff row", () => {
    const rows = [
      stubRow("a"),
      stubRow("b"),
      stubRow("c", { diffKeyBase: "diff-c" }),
      stubRow("d", { diffKeyBase: "diff-d" }),
      stubRow("e"),
    ];
    const byPage = new Map([
      ["p0", [0]],
      ["p1", [1]],
      ["p2", [2]],
      ["p3", [3]],
      ["p4", [4]],
    ]);
    const states: RowExpansionStates = {
      toolCallExpansionState: new Map([["a", {}]]),
      bashExpansionState: new Map([["b", {}]]),
      diffExpansionState: new Map(),
      diffCollapseState: new Map([
        ["diff-c", false],
        ["diff-d", true],
      ]),
    };
    expect(
      [
        ...collectProtectedPageIds(rows, byPage, (r) =>
          isRowUserExpanded(r, states)
        ),
      ].sort()
    ).toEqual(["p0", "p1", "p2"]);
    expect(isRowUserExpanded(rows[4], emptyStates())).toBe(false);
  });

  it("protects pages a live step writes to", () => {
    const rows = [
      stubRow("a"),
      stubRow("b", { target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } }),
      stubRow("c", {
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 1 },
      }),
    ];
    const byPage = new Map([
      ["p0", [0]],
      ["p1", [1]],
      ["p2", [2]],
    ]);
    // Step 2 of the queue is executing, and final-step pass 2 (-(1 + 1)).
    expect(
      [
        ...collectProtectedPageIds(rows, byPage, (r) =>
          isRowInLiveStep(r, [2, -2])
        ),
      ].sort()
    ).toEqual(["p0", "p2"]);
    expect(isRowInLiveStep(rows[0], [])).toBe(false);
  });
});
