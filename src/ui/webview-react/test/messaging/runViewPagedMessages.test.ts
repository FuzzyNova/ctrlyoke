/**
 * Client receive path for a paged run view (dev/backlog/
 * RUN_VIEW_PAYLOAD_FOLLOWUPS.md, round 5 step 2): aggregate expansion on
 * `RUN_VIEW_LOADED`, the page/body store, and `RUN_VIEW_PAGES_LOADED`.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type {
  OrderedCliHistoryEntry,
  OutputActivityEntry,
  WorkflowOutputHistory,
} from "@root/types/OutputHistoryTypes";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import {
  buildPagedRunHistory,
  type PagedRunHistory,
} from "@root/utils/RunViewPagedHistory";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
} from "@/types/messages";
import {
  WORKFLOW_VIEW_ADDRESS_KIND,
  RESOLVED_WORKFLOW_SOURCE_STATES,
} from "@root/types/DashboardConstants";

const { infoMock } = vi.hoisted(() => ({ infoMock: vi.fn() }));
vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: infoMock,
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import {
  getLoadedEventBody,
  getPendingRunViewPageIds,
  useRunViewPagesStore,
} from "@store/runViewPagesStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";

const ADDRESS_A: WorkflowViewAddress = {
  workflowKey: "wf-a" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T10-00-00-000Z" as never,
};
const ADDRESS_B: WorkflowViewAddress = {
  workflowKey: "wf-b" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T11-00-00-000Z" as never,
};

const bash = (command: string): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.BASH_COMMAND,
    data: {
      command,
      status: OPERATION_STATUS.COMPLETED,
      output: `${command}\n${"y".repeat(1500)}`,
    },
  }) as CliEvent;

function makeFullHistory(): WorkflowOutputHistory {
  const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
  const events = [bash("npm run a"), bash("npm run b"), bash("npm run c")];
  const activityEntries: OutputActivityEntry[] = events.map((event, index) => ({
    timestampMs: 1_000 + index,
    sequence: index + 1,
    target,
    runIndex: 0,
    attemptIndex: 0,
    kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
    events: [event],
  }));
  const aggregate: OrderedCliHistoryEntry = {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target,
    runIndex: 0,
    attemptIndex: 0,
    cliOutput: {
      structured: { events, metadata: {} },
      elapsed: 1,
      isStreaming: false,
      timestampMs: 2_000,
    },
    timestampMs: 2_000,
    sequence: 10,
  };
  return {
    workflowId: "paged-fixture",
    runId: 1,
    startedAt: 1_000,
    executionState: "COMPLETED" as WorkflowOutputHistory["executionState"],
    promptOutputs: {},
    orderedEntries: [aggregate],
    activityEntries,
  };
}

function makePaged(nextSequence = 7): PagedRunHistory {
  // A 2.2 KB budget puts each ~1.6 KB body on a page of its own.
  const paged = buildPagedRunHistory(makeFullHistory(), {
    pageBudgetBytes: 2_200,
    nextSequence,
  });
  expect(paged.pageTable.length).toBeGreaterThan(1);
  return paged;
}

function runViewMessage(
  paged: PagedRunHistory,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const [first] = paged.pageTable;
  return {
    address: ADDRESS_A,
    workingFile: { workflowName: "Paged", steps: [] },
    workflowName: "Paged",
    workflowProperties: {},
    runSummaries: [],
    history: paged.history,
    pagedHistory: true,
    nextSequence: 7,
    pageTable: paged.pageTable,
    initialPages: { [first.id]: paged.pages[first.id] },
    ...overrides,
  };
}

function dispatch(type: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type, ...payload } })
    );
  });
}

const pagesStore = () => useRunViewPagesStore.getState();

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    displayedViewAddress: null,
    appliedViewAddress: null,
    appliedDefinitionRevision: null,
    executionRunRef: null,
  });
  useRunViewPagesStore.getState().clear();
  infoMock.mockClear();
});

describe("paged RUN_VIEW_LOADED", () => {
  it("adopts file source markers and clears them on a view without sources", () => {
    renderHook(() => useInboundMessageRouter());
    const paged = makePaged();
    dispatch(
      MESSAGE_TYPES.RUN_VIEW_LOADED,
      runViewMessage(paged, {
        resolvedWorkflowSources: {
          p1: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
        },
      })
    );
    expect(useUiStore.getState().resolvedWorkflowSources).toEqual({
      p1: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
    });
    dispatch(
      MESSAGE_TYPES.RUN_VIEW_LOADED,
      runViewMessage(paged, { address: ADDRESS_B })
    );
    expect(useUiStore.getState().resolvedWorkflowSources).toEqual({});
  });

  it("clears source markers during navigation and restores them after a failed load", () => {
    useUiStore.setState({
      displayedViewAddress: ADDRESS_A,
      resolvedWorkflowSources: { p1: RESOLVED_WORKFLOW_SOURCE_STATES.MISSING },
    });
    const ui = useUiStore.getState();
    ui.requestRunViewLoad(ADDRESS_B, []);
    expect(useUiStore.getState().resolvedWorkflowSources).toEqual({});
    expect(
      useUiStore.getState().runViewLoadRollback?.resolvedWorkflowSources
    ).toEqual({ p1: RESOLVED_WORKFLOW_SOURCE_STATES.MISSING });
    useUiStore.getState().rollbackRunViewLoad();
    expect(useUiStore.getState().resolvedWorkflowSources).toEqual({
      p1: RESOLVED_WORKFLOW_SOURCE_STATES.MISSING,
    });
  });
  it("expands aggregate refs once, by reference, before the history is loaded", () => {
    const paged = makePaged();
    const aggregate = paged.history.orderedEntries[0];
    if (aggregate.kind !== OUTPUT_HISTORY_KINDS.CLI) throw new Error("cli");
    // Precondition: the host sent refs, not events.
    expect(aggregate.cliOutput.structured?.events).toEqual([]);
    expect(aggregate.cliOutput.structured?.pagedEventRefs).toHaveLength(3);

    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(paged));

    const held = useWorkflowStore.getState().historyOutputs;
    const heldAggregate = held?.orderedEntries[0];
    if (heldAggregate?.kind !== OUTPUT_HISTORY_KINDS.CLI) throw new Error("x");
    const events = heldAggregate.cliOutput.structured?.events ?? [];
    expect(events).toHaveLength(3);
    expect(heldAggregate.cliOutput.structured?.pagedEventRefs).toBeUndefined();
    // Same objects as the activity events: the client pays for pointers only.
    const activityEvents = (held?.activityEntries ?? []).flatMap(
      (entry) => entry.events ?? []
    );
    events.forEach((event, index) => expect(event).toBe(activityEvents[index]));
    // The message's own history is not mutated.
    expect(aggregate.cliOutput.structured?.pagedEventRefs).toHaveLength(3);
  });

  it("leaves an unpaged history untouched and the page store empty", () => {
    const full = makeFullHistory();
    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
      address: ADDRESS_A,
      workingFile: { workflowName: "Plain", steps: [] },
      workflowName: "Plain",
      workflowProperties: {},
      runSummaries: [],
      history: full,
      pagedHistory: false,
      nextSequence: 3,
    });
    const held = useWorkflowStore.getState().historyOutputs;
    expect(held?.activityEntries).toHaveLength(3);
    expect(pagesStore().paged).toBe(false);
    expect(pagesStore().pageTable).toEqual([]);
    expect(infoMock).not.toHaveBeenCalledWith(
      expect.stringContaining("[RunViewPaging]")
    );
  });

  it("seeds the initial pages and logs the receive", () => {
    const paged = makePaged();
    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(paged));

    const [first, second] = paged.pageTable;
    expect(pagesStore().paged).toBe(true);
    expect(pagesStore().nextSequence).toBe(7);
    expect(Object.keys(pagesStore().pages)).toEqual([first.id]);
    expect(pagesStore().residentBytes).toBe(first.bytes);
    expect(pagesStore().pageTable).toBe(paged.pageTable);
    expect(isLoaded(paged, first.id)).toBe(true);
    expect(isLoaded(paged, second.id)).toBe(false);
    expect(infoMock).toHaveBeenCalledWith(
      expect.stringMatching(/\[RunViewPaging\].*pages=\d+.*initialPages=1/)
    );
  });

  it("keeps resident pages whose ids are in a replacing table and drops the rest", () => {
    const first = makePaged(7);
    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(first));
    // Load a second page, then request a third so there is a pending one.
    const [p0, p1, p2] = first.pageTable;
    dispatch(MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED, {
      requestId: "r1",
      address: ADDRESS_A,
      nextSequence: 7,
      pages: { [p1.id]: first.pages[p1.id] },
    });
    pagesStore().markRequested([p2.id], "r2");
    expect(Object.keys(pagesStore().pages).sort()).toEqual(
      [p0.id, p1.id].sort()
    );

    // Replacement: same address, a table that still has p0 but not p1.
    const replacement = makePaged(7);
    const table = replacement.pageTable.filter((page) => page.id !== p1.id);
    dispatch(
      MESSAGE_TYPES.RUN_VIEW_LOADED,
      runViewMessage(replacement, {
        pageTable: table,
        initialPages: {},
      })
    );
    expect(Object.keys(pagesStore().pages)).toEqual([p0.id]);
    expect(pagesStore().residentBytes).toBe(p0.bytes);
    // The pending request for p2 survives (p2 is still in the table).
    expect(getPendingRunViewPageIds()).toEqual([p2.id]);
  });

  it("clears pending requests for pages a rewrite removed and ignores their late arrival", () => {
    const first = makePaged(7);
    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(first));
    const [, p1, p2] = first.pageTable;
    pagesStore().markRequested([p1.id], "r-dropped");
    pagesStore().markRequested([p1.id, p2.id], "r-mixed");
    expect(getPendingRunViewPageIds().sort()).toEqual([p1.id, p2.id].sort());

    // A rewind re-sends the run at a new watermark. Page ids carry the
    // watermark, so none of the old ids exist any more.
    const rewritten = makePaged(9);
    dispatch(
      MESSAGE_TYPES.RUN_VIEW_LOADED,
      runViewMessage(rewritten, { initialPages: {}, nextSequence: 9 })
    );
    expect(pagesStore().pendingRequests).toEqual({});
    expect(getPendingRunViewPageIds()).toEqual([]);
    expect(pagesStore().pages).toEqual({});
    expect(pagesStore().residentBytes).toBe(0);
    expect(pagesStore().nextSequence).toBe(9);

    // The reply to the pre-rewrite watermark is for a view that no longer exists.
    dispatch(MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED, {
      requestId: "r-mixed",
      address: ADDRESS_A,
      nextSequence: 7,
      pages: { [p2.id]: first.pages[p2.id] },
    });
    expect(pagesStore().pages[p2.id]).toBeUndefined();
  });

  it("hands the fetcher a new page-table identity on every paged replacement", () => {
    const first = makePaged(7);
    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(first));
    const before = pagesStore().pageTable;
    // Same ids, same watermark: still a replacement the fetcher must reset on.
    const again = makePaged(7);
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(again));
    expect(pagesStore().pageTable).not.toBe(before);
  });

  it("clears the store for another address and for an unpaged replacement", () => {
    const paged = makePaged();
    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(paged));
    expect(Object.keys(pagesStore().pages)).toHaveLength(1);

    dispatch(
      MESSAGE_TYPES.RUN_VIEW_LOADED,
      runViewMessage(paged, { address: ADDRESS_B, initialPages: {} })
    );
    expect(pagesStore().pages).toEqual({});
    expect(pagesStore().address).toEqual(ADDRESS_B);

    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
      address: ADDRESS_B,
      workingFile: { workflowName: "Plain", steps: [] },
      workflowName: "Plain",
      workflowProperties: {},
      runSummaries: [],
      history: makeFullHistory(),
      pagedHistory: false,
      nextSequence: 3,
    });
    expect(pagesStore().paged).toBe(false);
    expect(pagesStore().address).toBeNull();
  });
});

function isLoaded(paged: PagedRunHistory, pageId: string): boolean {
  const bodyId = Object.keys(paged.pages[pageId])[0];
  return (
    getLoadedEventBody({ pageId, bodyId, bytes: 0 }) ===
    paged.pages[pageId][bodyId]
  );
}

describe("RUN_VIEW_PAGES_LOADED", () => {
  function loadPaged(): PagedRunHistory {
    const paged = makePaged();
    renderHook(() => useInboundMessageRouter());
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, runViewMessage(paged));
    return paged;
  }

  it("adds pages in one store update and retires the request", () => {
    const paged = loadPaged();
    const [, p1, p2] = paged.pageTable;
    pagesStore().markRequested([p1.id, p2.id], "req-1");
    expect(getPendingRunViewPageIds().sort()).toEqual([p1.id, p2.id].sort());

    const before = pagesStore().bodiesVersion;
    const listener = vi.fn();
    const unsubscribe = useRunViewPagesStore.subscribe(listener);
    dispatch(MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED, {
      requestId: "req-1",
      address: ADDRESS_A,
      nextSequence: 7,
      pages: { [p1.id]: paged.pages[p1.id], [p2.id]: paged.pages[p2.id] },
    });
    unsubscribe();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(pagesStore().bodiesVersion).toBe(before + 1);
    expect(pagesStore().lastArrival).toEqual({
      version: before + 1,
      pageIds: [p1.id, p2.id],
    });
    expect(getPendingRunViewPageIds()).toEqual([]);
    expect(isLoaded(paged, p1.id)).toBe(true);
    expect(isLoaded(paged, p2.id)).toBe(true);
    expect(infoMock).toHaveBeenCalledWith(
      expect.stringContaining("pages arrived request=req-1 pages=2")
    );
  });

  it("ignores pages for a stale watermark or another address", () => {
    const paged = loadPaged();
    const [, p1] = paged.pageTable;
    const version = pagesStore().bodiesVersion;

    dispatch(MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED, {
      requestId: "stale",
      address: ADDRESS_A,
      nextSequence: 6,
      pages: { [p1.id]: paged.pages[p1.id] },
    });
    dispatch(MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED, {
      requestId: "other",
      address: ADDRESS_B,
      nextSequence: 7,
      pages: { [p1.id]: paged.pages[p1.id] },
    });
    expect(pagesStore().bodiesVersion).toBe(version);
    expect(Object.keys(pagesStore().pages)).not.toContain(p1.id);
  });

  it("ignores page ids the table does not list", () => {
    const paged = loadPaged();
    dispatch(MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED, {
      requestId: "x",
      address: ADDRESS_A,
      nextSequence: 7,
      pages: { "e99-99@7": {} },
    });
    expect(Object.keys(pagesStore().pages)).toHaveLength(1);
    expect(paged.pageTable.some((page) => page.id === "e99-99@7")).toBe(false);
  });
});

describe("evictPages", () => {
  it("removes bodies, adjusts resident bytes and bumps the version", () => {
    const paged = makePaged();
    const [p0, p1] = paged.pageTable;
    useRunViewPagesStore.getState().applyRunView({
      address: ADDRESS_A,
      pagedHistory: true,
      nextSequence: 7,
      pageTable: paged.pageTable,
      initialPages: {
        [p0.id]: paged.pages[p0.id],
        [p1.id]: paged.pages[p1.id],
      },
    });
    expect(pagesStore().residentBytes).toBe(p0.bytes + p1.bytes);
    const version = pagesStore().bodiesVersion;

    pagesStore().evictPages([p0.id, "unknown"]);
    expect(Object.keys(pagesStore().pages)).toEqual([p1.id]);
    expect(pagesStore().residentBytes).toBe(p1.bytes);
    expect(pagesStore().bodiesVersion).toBe(version + 1);

    // Evicting nothing resident is not an update.
    pagesStore().evictPages([p0.id]);
    expect(pagesStore().bodiesVersion).toBe(version + 1);
  });
});
