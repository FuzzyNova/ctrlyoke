import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubElementLayoutForFile } from "../../fixtures/elementLayout";
import {
  HISTORY_SEARCH_DEBOUNCE_MS,
  HistorySearchDrawer,
} from "@components/search/HistorySearchDrawer";
import { useWorkflowStore } from "@store/workflowStore";
import {
  ALL_HISTORY_EVENT_KINDS,
  DEFAULT_HISTORY_SEARCH_FILTERS,
  useUiStore,
  type HistorySearchFilterState,
} from "@store/uiStore";
import {
  ALL_WORKFLOW_HARNESSES,
  ALL_WORKFLOW_STATES,
} from "@utils/dateRangeFilter";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  HISTORY_EVENT_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

const postMessage = vi.mocked(window.vscodeApi!.postMessage);

// The result list's scroller. Not `.overflow-y-auto`: the header above it
// scrolls too when filters outgrow a short viewport.
const RESULTS_SCROLLER = '[data-history-search-results="true"]';

stubElementLayoutForFile({
  height: (element) => (element.matches(RESULTS_SCROLLER) ? 100 : 20),
  width: () => 400,
});

const result = {
  workflowKey: "workflow-1" as never,
  runRef: "run-1" as never,
  workflowName: "Search Workflow",
  runId: 3,
  startedAt: 1234,
  executionState: "completed",
  target: { kind: "queue" as const, stepIndex: 0 },
  eventKind: "response" as const,
  matchField: "content" as const,
  matchSnippet: "needle found here",
  matchContext: "Prompt 1",
};

function results(count: number) {
  return Array.from({ length: count }, (_unused, index) => ({
    ...result,
    runRef: `run-${index}` as never,
    runId: index,
  }));
}

function renderSearch(
  filters: HistorySearchFilterState = DEFAULT_HISTORY_SEARCH_FILTERS
) {
  useUiStore.getState().openHistorySearch();
  useUiStore.getState().setHistorySearchFilters({
    ...filters,
    eventKinds: [...filters.eventKinds],
    harnesses: [...filters.harnesses],
    executionStates: [...filters.executionStates],
    dateRange: { ...filters.dateRange },
  });
  useUiStore.getState().setHistorySearchQuery("needle");
  const view = render(<HistorySearchDrawer />);

  act(() => {
    vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS);
  });
  postMessage.mockClear();
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  useUiStore.getState().resetUi();
  useWorkflowStore.setState({ workflowName: null });
  postMessage.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("HistorySearchDrawer filters", () => {
  it("keeps later workflow-only pages scoped to the workflow that issued page zero", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-a" as never,
      },
    });
    const view = renderSearch({
      ...DEFAULT_HISTORY_SEARCH_FILTERS,
      workflowOnly: true,
    });
    act(() => {
      useUiStore.setState({
        displayedViewAddress: {
          workflowKey: "workflow-b" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-b" as never,
        },
      });
      useUiStore.getState().setHistorySearchResults(results(50), false, {
        totalCount: 100,
      });
    });
    const scroller =
      view.container.querySelector<HTMLElement>(RESULTS_SCROLLER);
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    act(() => {
      scroller.scrollTop = 5000;
      fireEvent.scroll(scroller);
    });

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      offset: 50,
      filters: { workflowKeys: ["workflow-a"] },
    });
  });

  it("sends no narrowing filters while every option is still selected", () => {
    useUiStore.getState().openHistorySearch();
    useUiStore.getState().setHistorySearchQuery("needle");
    render(<HistorySearchDrawer />);

    act(() => {
      vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS);
    });

    // A full selection must not reach the backend as a filter. `harnesses` is
    // the dangerous one: the backend drops documents with no harness whenever
    // that filter is present, and status messages plus script/pre-condition/
    // end-condition output legitimately have none. Sending the complete list
    // would hide all of them with no filter actually turned on.
    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {},
    });
  });

  it("sends deep search on the initial query and on paged requests", () => {
    const view = renderSearch();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Deep search (slower; re-reads run history from disk)",
      })
    );

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {},
      deep: true,
    });

    act(() => {
      useUiStore.getState().setHistorySearchResults(results(40), false, {
        totalCount: 100,
      });
    });
    const scroller =
      view.container.querySelector<HTMLElement>(RESULTS_SCROLLER);
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    act(() => {
      scroller.scrollTop = 5000;
      fireEvent.scroll(scroller);
    });

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      offset: 50,
      filters: {},
      deep: true,
    });
  });

  it("sends regex search on the initial query and on paged requests", () => {
    const view = renderSearch();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Regex search (potentially slower; case-insensitive regular expression)",
      })
    );

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {},
      regex: true,
    });

    act(() => {
      useUiStore.getState().setHistorySearchResults(results(40), false, {
        totalCount: 100,
      });
    });
    const scroller =
      view.container.querySelector<HTMLElement>(RESULTS_SCROLLER);
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    act(() => {
      scroller.scrollTop = 5000;
      fireEvent.scroll(scroller);
    });

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      offset: 50,
      filters: {},
      regex: true,
    });
  });

  it("changes the virtualized listing identity when regex mode flips", () => {
    const view = renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 1,
      });
    });

    const listing = () =>
      view.container.querySelector<HTMLElement>(
        "[data-history-search-listing-id]"
      );
    const substringListingId = listing()?.dataset.historySearchListingId;
    expect(substringListingId).toContain(":substring");

    fireEvent.click(
      screen.getByRole("button", {
        name: "Regex search (potentially slower; case-insensitive regular expression)",
      })
    );
    act(() => {
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 1,
      });
    });

    const regexListingId = listing()?.dataset.historySearchListingId;
    expect(regexListingId).toContain(":regex");
    expect(regexListingId).not.toBe(substringListingId);
  });

  it("renders invalid regex feedback without showing no results", () => {
    renderSearch();
    act(() => {
      useUiStore
        .getState()
        .setHistorySearchError(
          'Invalid history search pattern "[": Unterminated character class'
        );
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Invalid history search pattern"
    );
    expect(screen.queryByText("No results")).not.toBeInTheDocument();
    expect(useUiStore.getState().historySearchLoading).toBe(false);
    expect(
      screen.getByRole("searchbox", { name: "Search workflow history" })
    ).toBeInTheDocument();
  });

  it("re-issues the current query as a fresh listing when deep search toggles", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(50), false, {
        offset: 950,
        totalCount: 1000,
      });
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Deep search (slower; re-reads run history from disk)",
      })
    );

    expect(useUiStore.getState().historySearchResults).toEqual([]);
    expect(useUiStore.getState().historySearchLoading).toBe(true);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SEARCH_HISTORY,
        query: "needle",
        listingId: expect.any(String),
        limit: 50,
        filters: {},
        deep: true,
      })
    );
  });

  it("re-issues a filtered search immediately and clears the listing", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults([], false, {
        totalCount: 2450,
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "All Events" }));
    expect(screen.getByRole("button", { name: "Steer Message" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Question" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Terminal Output" })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Prompt" }));

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {
        eventKinds: ALL_HISTORY_EVENT_KINDS.filter(
          (kind) => kind !== HISTORY_EVENT_KINDS.PROMPT
        ),
      },
    });
    expect(useUiStore.getState().historySearchTotalCount).toBe(0);
    expect(useUiStore.getState().historySearchResults).toEqual([]);
  });

  it("includes active filters when loading another page", () => {
    const view = renderSearch({
      ...DEFAULT_HISTORY_SEARCH_FILTERS,
      pathContains: "src/ui",
    });
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(40), false, {
        totalCount: 100,
      });
    });

    const scroller =
      view.container.querySelector<HTMLElement>(RESULTS_SCROLLER);
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    act(() => {
      scroller.scrollTop = 5000;
      fireEvent.scroll(scroller);
      fireEvent.scroll(scroller);
    });

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      offset: 50,
      filters: {
        pathContains: "src/ui",
      },
    });
  });

  it("requests the scrolled-to window directly instead of every page before it", () => {
    // Search result pages are addressed by absolute offset, so landing near the
    // end of a large listing must fetch that window in one request. The old
    // sequential-cursor chain walked every intervening page to get there, which
    // on a several-thousand-result search meant dozens of round trips before
    // the rows under the viewport appeared.
    const view = renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(40), false, {
        totalCount: 1000,
      });
    });

    const scroller =
      view.container.querySelector<HTMLElement>(RESULTS_SCROLLER);
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    act(() => {
      scroller.scrollTop = 999999;
      fireEvent.scroll(scroller);
      fireEvent.scroll(scroller);
    });

    const requestedOffsets = postMessage.mock.calls.map(
      (call) => (call[0] as { offset?: number }).offset
    );
    expect(requestedOffsets.length).toBeGreaterThan(0);
    // Nothing between the loaded head and the viewport window is fetched.
    expect(requestedOffsets.every((offset) => (offset ?? 0) >= 900)).toBe(true);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SEARCH_HISTORY,
        query: "needle",
        listingId: expect.any(String),
        limit: 50,
        offset: 950,
      })
    );
  });

  it("explains the one-result-per-event counting model while a query is active", () => {
    // Without this, a user comparing the drawer's count against the output
    // find bar's occurrence count concludes results are missing. It lives in
    // the sticky header because the result list is virtualized and thousands
    // of rows long, so anything below it is never read; it waits behind the
    // ⓘ beside the count so it costs no rows until asked for.
    renderSearch();
    expect(
      screen.queryByRole("button", { name: "What counts as a result" })
    ).not.toBeInTheDocument();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(5), false, {
        totalCount: 5,
      });
    });
    expect(
      screen.queryByText(/one matching event, not one occurrence/)
    ).not.toBeInTheDocument();
    const info = screen.getByRole("button", {
      name: "What counts as a result",
    });
    expect(info).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(info);
    expect(info).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByText(/one matching event, not one occurrence/)
    ).toBeInTheDocument();

    act(() => {
      useUiStore.getState().setHistorySearchQuery("n");
    });
    expect(
      screen.queryByText(/one matching event, not one occurrence/)
    ).not.toBeInTheDocument();
  });

  it("re-requests a page whose head is loaded but whose tail is still missing", () => {
    // A still-running scan pushes partial results, which can fill the head of
    // a page while its tail is outstanding. Testing only the page's first row
    // reads that half-filled page as loaded, and the rows behind it stay
    // placeholders for good — the listing asks for each offset once.
    const view = renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(50), false, {
        totalCount: 200,
        countState: "atLeast",
      });
      useUiStore.getState().setHistorySearchResults(results(21), true, {
        offset: 50,
        totalCount: 200,
        countState: "atLeast",
      });
    });

    const scroller =
      view.container.querySelector<HTMLElement>(RESULTS_SCROLLER);
    expect(scroller).not.toBeNull();
    if (!scroller) return;

    act(() => {
      // Past index 70, where the second page stops being filled in.
      scroller.scrollTop = 7800;
      fireEvent.scroll(scroller);
      fireEvent.scroll(scroller);
    });

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SEARCH_HISTORY,
        query: "needle",
        listingId: expect.any(String),
        limit: 50,
        offset: 50,
      })
    );
  });

  it("merges a page into the sparse listing at its absolute offset", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(50), false, {
        totalCount: 1000,
      });
      useUiStore.getState().setHistorySearchResults(results(50), false, {
        offset: 950,
        totalCount: 1000,
      });
    });

    const state = useUiStore.getState();
    expect(state.historySearchTotalCount).toBe(1000);
    expect(state.historySearchResults[950]).toBeDefined();
    expect(state.historySearchResults[500]).toBeUndefined();
    // The header reports the match count only — it must not drift with how
    // much of the listing happens to be fetched.
    expect(screen.getByText("1,000 results")).toBeInTheDocument();
  });

  it("numbers rows by absolute position, placeholders included", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(3), false, {
        totalCount: 1000,
      });
    });

    expect(screen.getByText("#1")).toBeInTheDocument();
    expect(screen.getByText("#3")).toBeInTheDocument();

    const placeholders = Array.from(
      document.querySelectorAll('[data-history-search-placeholder="true"]')
    );
    expect(placeholders.length).toBeGreaterThan(0);
    // A placeholder's ordinal comes from its own virtual index, so position
    // stays readable while scrolling over rows that have not arrived.
    const firstPlaceholderIndex = Number(
      placeholders[0]?.getAttribute("data-placeholder-index")
    );
    expect(placeholders[0]?.textContent).toContain(
      `#${(firstPlaceholderIndex + 1).toLocaleString()}`
    );
  });

  it("does not render a Load more button when more results are available", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(40), false, {
        totalCount: 100,
      });
    });

    expect(
      screen.queryByRole("button", { name: "Load more" })
    ).not.toBeInTheDocument();
  });

  it("renders placeholders for trailing results that are not loaded yet", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 100,
      });
    });

    expect(
      document.querySelector('[data-history-search-placeholder="true"]')
    ).toBeInTheDocument();
  });

  it("keeps loaded results when reopening after navigating to a result", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 1,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: /Search Workflow/ }));
    postMessage.mockClear();

    act(() => {
      useUiStore.getState().openHistorySearch();
    });

    expect(screen.getByText("needle found here")).toBeInTheDocument();
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.SEARCH_HISTORY })
    );
  });

  it("selects output for the target workflow instance when opening a result", () => {
    useUiStore.getState().setLoadedWorkflows([
      {
        id: "search-workflow-instance",
        workflowKey: result.workflowKey,
      } as never,
    ]);
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 1,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: /Search Workflow/ }));

    expect(
      useUiStore.getState().activeOutputTabs["search-workflow-instance"]
    ).toBe("output");
    expect(
      useUiStore.getState().activeOutputTabs[result.workflowKey]
    ).toBeUndefined();
  });

  it.each([
    ["a result's attempt", { runIndex: 1, attemptIndex: 2 }],
    [
      "a child run result's attempt",
      {
        runIndex: 0,
        attemptIndex: 1,
        childPath: [{ segment: "child-1" as never, attempt: 1 }],
      },
    ],
    ["no attempt for a result without one", {}],
  ])("stages %s with the navigation", (_name, extra) => {
    renderSearch();
    act(() => {
      useUiStore
        .getState()
        .setHistorySearchResults([{ ...result, ...extra }], false, {
          totalCount: 1,
        });
    });

    fireEvent.click(screen.getByRole("button", { name: /Search Workflow/ }));

    const { childPath: _childPath, ...attempt } = extra as {
      childPath?: unknown;
    };
    expect(useUiStore.getState().pendingHistorySearchNavigation).toEqual({
      address: {
        workflowKey: result.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: result.runRef,
      },
      findQuery: "needle",
      target: result.target,
      ...attempt,
    });
  });

  it("re-issues immediately when the harness filter changes", () => {
    renderSearch();
    fireEvent.click(screen.getByRole("button", { name: "All Harnesses" }));
    fireEvent.click(screen.getByRole("button", { name: "Claude Code" }));

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {
        harnesses: ALL_WORKFLOW_HARNESSES.filter(
          (harness) => harness !== HARNESS_IDS.CLAUDE_CLI
        ),
      },
    });
  });

  it("re-issues immediately when the run outcome filter changes", () => {
    renderSearch();
    fireEvent.click(screen.getByRole("button", { name: "All Outcomes" }));
    fireEvent.click(
      screen.getByRole("button", { name: EXECUTION_STATES.ERROR })
    );

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {
        executionStates: ALL_WORKFLOW_STATES.filter(
          (state) => state !== EXECUTION_STATES.ERROR
        ),
      },
    });
  });

  it("debounces file path changes", () => {
    renderSearch();
    fireEvent.click(screen.getByRole("button", { name: "File path contains" }));
    const pathInput = screen.getByRole("textbox", {
      name: "File path contains",
    });

    fireEvent.change(pathInput, { target: { value: "webview-react" } });
    expect(postMessage).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS - 1);
    });
    expect(postMessage).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {
        pathContains: "webview-react",
      },
    });
  });

  it("hides workflow scope without a lineage and sends its key when checked", () => {
    renderSearch();
    expect(
      screen.queryByRole("button", { name: /This workflow only/ })
    ).not.toBeInTheDocument();

    act(() => {
      useUiStore.setState({
        displayedViewAddress: {
          workflowKey: "workflow-1" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1" as never,
        },
      });
      useWorkflowStore.setState({ workflowName: "Search Workflow" });
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "This workflow only: Search Workflow",
      })
    );

    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {
        workflowKeys: ["workflow-1"],
      },
    });
  });

  it("highlights exactly the pills whose filters narrow the results", () => {
    renderSearch({
      ...DEFAULT_HISTORY_SEARCH_FILTERS,
      eventKinds: ALL_HISTORY_EVENT_KINDS.slice(0, -1),
      pathContains: "src/ui",
    });

    const pill = (name: string) => screen.getByRole("button", { name });
    expect(pill(`${ALL_HISTORY_EVENT_KINDS.length - 1} Events`)).toHaveClass(
      "cy-filter-pill-active"
    );
    expect(pill("File path contains")).toHaveClass("cy-filter-pill-active");
    expect(pill("File path contains")).toHaveTextContent("Path: src/ui");
    expect(pill("All Harnesses")).not.toHaveClass("cy-filter-pill-active");
    expect(pill("Workflow date range")).not.toHaveClass(
      "cy-filter-pill-active"
    );
    expect(pill("Clear history search filters")).toBeInTheDocument();
  });

  it("offers Clear only while a filter is active", () => {
    renderSearch();
    expect(
      screen.queryByRole("button", { name: "Clear history search filters" })
    ).not.toBeInTheDocument();
  });

  it("sets a date preset from the date pill's popup", () => {
    renderSearch();
    fireEvent.click(
      screen.getByRole("button", { name: "Workflow date range" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Last 7 days" }));

    expect(useUiStore.getState().historySearchFilters.dateRange.preset).toBe(
      "last7"
    );
    expect(
      screen.getByRole("button", { name: "Workflow date range" })
    ).toHaveTextContent("Last 7 days");
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: expect.objectContaining({ since: expect.any(Number) }),
      })
    );
  });

  it("resets filters with clear-all and re-issues the default search", () => {
    renderSearch({
      ...DEFAULT_HISTORY_SEARCH_FILTERS,
      eventKinds: ALL_HISTORY_EVENT_KINDS.slice(0, -1),
      harnesses: ALL_WORKFLOW_HARNESSES.slice(0, -1),
      executionStates: ALL_WORKFLOW_STATES.slice(0, -1),
      pathContains: "src/ui",
      dateRange: {
        preset: "custom",
        from: "2026-01-01",
        to: "2026-01-02",
      },
      workflowOnly: true,
    });
    act(() => {
      useUiStore.getState().setHistorySearchResults([], false, {
        totalCount: 2450,
      });
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Clear history search filters" })
    );

    expect(useUiStore.getState().historySearchFilters).toEqual(
      expect.objectContaining({
        pathContains: "",
        workflowOnly: false,
      })
    );
    expect(useUiStore.getState().historySearchTotalCount).toBe(0);
    expect(postMessage).toHaveBeenLastCalledWith({
      type: MESSAGE_TYPES.SEARCH_HISTORY,
      query: "needle",
      listingId: expect.any(String),
      limit: 50,
      filters: {},
    });
  });

  it("adds the filtered suffix only when a filter is active", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 2450,
      });
    });
    expect(screen.getByText("2,450 results")).not.toHaveTextContent(
      "(filtered)"
    );

    act(() => {
      useUiStore.getState().setHistorySearchFilters({
        ...DEFAULT_HISTORY_SEARCH_FILTERS,
        pathContains: "src/ui",
      });
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 2450,
      });
    });
    expect(screen.getByText("2,450 results (filtered)")).toBeInTheDocument();
  });

  it("shows when the search is using the fallback index path", () => {
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults([result], false, {
        totalCount: 1,
        indexState: "fallback",
      });
    });

    expect(screen.getByText("Using fallback search")).toBeInTheDocument();
  });

  it("does not re-issue or clear the listing when the displayed workflow changes in the background", () => {
    // Regression test: `displayedViewAddress.workflowKey` changes whenever the
    // dashboard's own view navigates (e.g. a live workflow elsewhere advances
    // to a new run) while the drawer stays open. With `workflowOnly` off
    // (the default), that key has no effect on the search payload, so it must
    // not retrigger a search — a spurious re-search wipes every page already
    // fetched beyond the first, and previously-requested offsets were never
    // re-fetched afterwards, leaving permanent gaps in the results list.
    renderSearch();
    act(() => {
      useUiStore.getState().setHistorySearchResults(results(50), false, {
        offset: 950,
        totalCount: 1000,
      });
    });
    expect(useUiStore.getState().historySearchResults[950]).toBeDefined();

    act(() => {
      useUiStore.setState({
        displayedViewAddress: {
          workflowKey: "some-other-workflow" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-9" as never,
        },
      });
    });
    act(() => {
      vi.advanceTimersByTime(HISTORY_SEARCH_DEBOUNCE_MS);
    });

    expect(postMessage).not.toHaveBeenCalled();
    expect(useUiStore.getState().historySearchResults[950]).toBeDefined();
  });
});
