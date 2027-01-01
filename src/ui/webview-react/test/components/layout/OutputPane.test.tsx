import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { OutputPane } from "@components/layout/output-section/OutputPane";
import { OUTPUT_STICKY_TOP_CSS_VAR } from "@components/output/outputStyles";
import {
  EXECUTION_STATES,
  OUTPUT_ROW_KINDS,
  OUTPUT_TABS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import {
  RUN_VIEW_PAGE_KINDS,
  type RunViewPageTableEntry,
} from "@root/utils/RunViewPagedHistory";
import type { VirtualItem } from "@tanstack/react-virtual";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
} from "@/types/messages";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { useUiStore } from "@store/uiStore";
import { getTargetKey } from "@utils/outputProjection";
import type { OutputRenderRow } from "@utils/outputRows";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import * as outputFind from "@utils/outputFind";

type OutputPaneProps = ComponentProps<typeof OutputPane>;

function buildProps(
  scrollContainerRef: React.RefObject<HTMLDivElement | null>,
  overrides: Partial<OutputPaneProps> = {}
): OutputPaneProps {
  return {
    activeOutputTab: OUTPUT_TABS.OUTPUT,
    bashExpansionState: new Map(),
    contentHeight: 0,
    hasOutput: false,
    isExecutionActive: false,
    isNavigationTargetVirtualized: false,
    isOutputCollapsed: false,
    isOutputScrollSeeking: false,
    isOutputVirtualized: false,
    atomicContextReferences: false,
    minimapSteps: [],
    nonVirtualRows: [],
    nonVirtualSpacerHeight: 0,
    outputRef: (element) => {
      scrollContainerRef.current = element;
    },
    scrollContainerRef,
    renderedScrollSeekIndices: new Set(),
    rows: [],
    showVirtualizationOverlay: false,
    virtualRows: [],
    virtualizedTotalSize: 0,
    measureRowElement: () => {},
    measureStaticRowElement: () => {},
    runBanner: {
      runId: 1,
      startedAt: 0,
      executionState: EXECUTION_STATES.COMPLETED,
    },
    isRunBannerPinned: false,
    onToggleRunBannerPinned: vi.fn(),
    isStepHeaderPinned: true,
    rowStarts: [],
    showBackToLive: false,
    onBackToLive: vi.fn(),
    onBashExpansionChange: vi.fn(),
    onScriptVerdictExpansionChange: vi.fn(),
    onScriptOutputExpansionChange: vi.fn(),
    onContextMenuOpen: vi.fn(),
    onDiffCollapsedChange: vi.fn(),
    onDiffGapExpand: vi.fn(),
    onFileUndo: vi.fn(),
    onMinimapStepClick: vi.fn(),
    hiddenActivityKeys: new Set(),
    onMinimapStepToggle: vi.fn(),
    onMinimapStepSolo: vi.fn(),
    onOutputProfilerRender: vi.fn(),
    onPromptView: vi.fn(),
    onScroll: vi.fn(),
    onTouchCancel: vi.fn(),
    onTouchEnd: vi.fn(),
    onTouchMove: vi.fn(),
    onTouchStart: vi.fn(),
    onToolCallExpansionChange: vi.fn(),
    onUserInputCapture: vi.fn(),
    onWheel: vi.fn(),
    ...overrides,
  };
}

describe("OutputPane sticky offset", () => {
  it("offsets sticky content by the pinned banner and clears it when unpinned", () => {
    const scrollContainerRef: { current: HTMLDivElement | null } = {
      current: null,
    };
    const { rerender } = render(
      <OutputPane
        {...buildProps(scrollContainerRef, { isRunBannerPinned: true })}
      />
    );
    const scrollElement = scrollContainerRef.current!;
    // jsdom has no layout, so the measured banner height is 0px — what this
    // pins is that the variable is published while pinned at all.
    expect(
      scrollElement.style.getPropertyValue(OUTPUT_STICKY_TOP_CSS_VAR)
    ).toBe("0px");

    rerender(
      <OutputPane
        {...buildProps(scrollContainerRef, { isRunBannerPinned: false })}
      />
    );
    expect(
      scrollElement.style.getPropertyValue(OUTPUT_STICKY_TOP_CSS_VAR)
    ).toBe("");
  });
});

describe("OutputPane focus", () => {
  // VS Code's webview copy refocuses the last focused element when focus is
  // on <body>, stealing the output selection; the pane must take focus itself.
  it("can take focus so Ctrl/Cmd+C copies the output selection", () => {
    const scrollContainerRef: { current: HTMLDivElement | null } = {
      current: null,
    };
    render(<OutputPane {...buildProps(scrollContainerRef)} />);
    const scrollElement = scrollContainerRef.current!;
    expect(scrollElement.tabIndex).toBe(-1);

    scrollElement.focus();
    expect(document.activeElement).toBe(scrollElement);
  });
});

describe("OutputPane bookmark row memoization", () => {
  it("re-renders only the row whose bookmark reference changed", () => {
    const first: OutputRenderRow = {
      key: "memo-first",
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      estimateSize: 40,
      text: "First response",
      rawTextOutput: false,
      animated: false,
    };
    const second: OutputRenderRow = {
      ...first,
      key: "memo-second",
      text: "Second response",
    };
    const bookmark: OutputBookmark = {
      id: "bookmark-first",
      anchor: { sequence: 1, eventIndex: 0, eventType: CLI_EVENT_TYPES.TEXT },
      name: "First",
      color: "orange",
      createdAt: 1,
    };
    const renderSegments = vi.spyOn(outputFind, "getOutputRowSearchSegments");
    const scrollContainerRef: { current: HTMLDivElement | null } = {
      current: null,
    };
    const props = buildProps(scrollContainerRef, {
      hasOutput: true,
      rows: [first, second],
      nonVirtualRows: [first, second],
      runBanner: undefined,
      bookmarksByRowKey: new Map(),
    });
    const view = render(<OutputPane {...props} />);
    const renderedKeys = () =>
      renderSegments.mock.calls.map(([row]) => row.key);
    expect(renderedKeys()).toEqual([first.key, second.key]);

    renderSegments.mockClear();
    view.rerender(
      <OutputPane
        {...props}
        bookmarksByRowKey={new Map([[first.key, bookmark]])}
      />
    );
    expect(renderedKeys()).toEqual([first.key]);
  });
});

describe("OutputPane sticky step header", () => {
  const TARGET = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
  const ROWS: OutputRenderRow[] = [
    {
      key: "header",
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      target: TARGET,
      estimateSize: 40,
      groupStart: true,
      output: { elapsed: 0, isStreaming: false },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      stepName: "Make interpreter probe async",
      attemptIndex: 0,
      runIndex: 0,
    },
    {
      key: "prompt",
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      target: TARGET,
      estimateSize: 40,
      text: "Replace the synchronous probes",
    },
    {
      key: "response",
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target: TARGET,
      estimateSize: 1000,
      text: "Done.",
      rawTextOutput: false,
      animated: false,
    },
  ];
  const bookmark: OutputBookmark = {
    id: "bookmark-sticky-test",
    anchor: { sequence: 4, eventIndex: 0, eventType: CLI_EVENT_TYPES.TEXT },
    name: "Should not stick",
    color: "orange",
    createdAt: 1,
  };

  function stubRect(element: Element, top: number, bottom: number): void {
    vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ x: 0, y: top, width: 400, height: bottom - top })
    );
  }

  /** Lays the pane out as if scrolled `scrollTop` px into the rows. */
  function scrollRowsTo(scrollElement: HTMLElement, scrollTop: number): void {
    stubRect(scrollElement, 0, 300);
    stubRect(
      scrollElement.querySelector("[data-output-row-container]")!,
      -scrollTop,
      1080 - scrollTop
    );
    const slot = scrollElement.querySelector(".sticky")!;
    stubRect(slot, 0, 0);
    fireEvent.scroll(scrollElement);
  }

  function renderPane(overrides: Partial<OutputPaneProps> = {}) {
    const scrollContainerRef: { current: HTMLDivElement | null } = {
      current: null,
    };
    const view = render(
      <OutputPane
        {...buildProps(scrollContainerRef, {
          hasOutput: true,
          rows: ROWS,
          nonVirtualRows: ROWS,
          rowStarts: [0, 40, 80],
          contentHeight: 1080,
          runBanner: undefined,
          bookmarksByRowKey: new Map([
            ["header", bookmark],
            ["prompt", bookmark],
          ]),
          ...overrides,
        })}
      />
    );
    return { ...view, scrollElement: scrollContainerRef.current! };
  }

  afterEach(() => {
    useUiStore.setState({ outputInViewTargetKeys: [] });
  });

  it("sticks the step's header and prompt once the header scrolls away", () => {
    const { scrollElement, queryByTestId, getByTestId } = renderPane();
    scrollRowsTo(scrollElement, 0);
    expect(queryByTestId("output-sticky-step")).toBeNull();

    scrollRowsTo(scrollElement, 200);
    const sticky = getByTestId("output-sticky-step");
    expect(sticky).toHaveTextContent("Make interpreter probe async");
    expect(sticky).toHaveTextContent("Replace the synchronous probes");
    expect(sticky.querySelector("[data-output-bookmark-outline]")).toBeNull();
    // One header line plus one prompt line, never more.
    const previewClip = sticky.lastElementChild as HTMLElement;
    expect(previewClip.style.maxHeight).toContain("1lh");
    expect(useUiStore.getState().outputInViewTargetKeys).toEqual([
      getTargetKey(TARGET),
    ]);

    // Scrolling back up lets the real header take its place again.
    scrollRowsTo(scrollElement, 0);
    expect(queryByTestId("output-sticky-step")).toBeNull();
  });

  it("keeps reporting the steps in view while the sticky header is unpinned", () => {
    const { scrollElement, queryByTestId } = renderPane({
      isStepHeaderPinned: false,
    });
    scrollRowsTo(scrollElement, 200);
    expect(queryByTestId("output-sticky-step")).toBeNull();
    expect(useUiStore.getState().outputInViewTargetKeys).toEqual([
      getTargetKey(TARGET),
    ]);
  });

  it("reports no steps in view while the output tab is hidden", () => {
    useUiStore.setState({ outputInViewTargetKeys: [getTargetKey(TARGET)] });
    renderPane({ activeOutputTab: OUTPUT_TABS.TERMINAL });
    expect(useUiStore.getState().outputInViewTargetKeys).toEqual([]);
  });
});

describe("OutputPane stub rows of a paged run view", () => {
  const TARGET = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
  const BODY = { pageId: "e0-0@1", bodyId: "b0", bytes: 64 };
  const STUB_ROW: OutputRenderRow = {
    key: "stub",
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target: TARGET,
    estimateSize: 123,
    event: {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: { command: "npm test", status: OPERATION_STATUS.COMPLETED },
      body: BODY,
    },
    eventIndex: 0,
    rawTextOutput: false,
    hideDiff: false,
  };
  const TEXT_ROW: OutputRenderRow = {
    key: "text",
    rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
    target: TARGET,
    estimateSize: 40,
    text: "Done.",
    rawTextOutput: false,
    animated: false,
  };
  const ROWS = [TEXT_ROW, STUB_ROW];
  const bookmark: OutputBookmark = {
    id: "bookmark-stub",
    anchor: {
      sequence: 8,
      eventIndex: 0,
      eventType: CLI_EVENT_TYPES.BASH_COMMAND,
    },
    name: "Install tools",
    color: "cyan",
    createdAt: 1,
  };

  afterEach(() => {
    useRunViewPagesStore.getState().clear();
  });

  function seedBody(): void {
    const page: RunViewPageTableEntry = {
      id: BODY.pageId,
      kind: RUN_VIEW_PAGE_KINDS.EVENTS,
      firstOrdinal: 0,
      lastOrdinal: 0,
      bodyCount: 1,
      bytes: 64,
    };
    useRunViewPagesStore.getState().applyRunView({
      address: {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        workflowKey: "w",
        runRef: "run-1",
      } as WorkflowViewAddress,
      pagedHistory: true,
      nextSequence: 1,
      pageTable: [page],
      initialPages: { [BODY.pageId]: { [BODY.bodyId]: { output: "ok" } } },
    });
  }

  function renderPane(overrides: Partial<OutputPaneProps>) {
    const scrollContainerRef: { current: HTMLDivElement | null } = {
      current: null,
    };
    const view = render(
      <OutputPane
        {...buildProps(scrollContainerRef, {
          hasOutput: true,
          rows: ROWS,
          runBanner: undefined,
          ...overrides,
        })}
      />
    );
    const rowElement = (key: string) =>
      view.container.querySelector<HTMLElement>(`[data-row-key="${key}"]`)!;
    return { ...view, rowElement };
  }

  const measuredKeys = (measure: ReturnType<typeof vi.fn>) =>
    measure.mock.calls
      .map(([element]) => (element as HTMLElement | null)?.dataset.rowKey)
      .filter(Boolean);

  const virtualRows: VirtualItem[] = ROWS.map((row, index) => ({
    index,
    key: row.key,
    start: index * 100,
    end: index * 100 + 77,
    size: 77,
    lane: 0,
  }));

  it("renders a stub row with no body as a loading placeholder at rest and does not measure it", () => {
    const measureRowElement = vi.fn();
    const { rowElement } = renderPane({
      isOutputVirtualized: true,
      bookmarksByRowKey: new Map([["stub", bookmark]]),
      isOutputScrollSeeking: false,
      virtualRows,
      virtualizedTotalSize: 200,
      measureRowElement,
    });
    const placeholder = rowElement("stub").querySelector<HTMLElement>(
      "[data-placeholder-reason]"
    );
    expect(placeholder?.dataset.placeholderReason).toBe("loading");
    expect(placeholder?.textContent).toContain("Loading");
    expect(placeholder?.style.height).toBe("77px");
    expect(
      rowElement("stub")
        .querySelector("[data-output-bookmark-outline]")
        ?.getAttribute("style")
    ).toContain("border: 2px solid var(--vscode-terminal-ansiCyan)");
    expect(
      rowElement("text").querySelector("[data-placeholder-reason]")
    ).toBeNull();
    expect(measuredKeys(measureRowElement)).toEqual(["text"]);
  });

  it("renders the row itself once its body is in the store", () => {
    seedBody();
    const measureRowElement = vi.fn();
    const { rowElement } = renderPane({
      isOutputVirtualized: true,
      virtualRows,
      virtualizedTotalSize: 200,
      measureRowElement,
    });
    expect(
      rowElement("stub").querySelector("[data-placeholder-reason]")
    ).toBeNull();
    expect(measuredKeys(measureRowElement)).toEqual(["text", "stub"]);
  });

  it("keeps the rows of a text selection rendered while seeking", () => {
    seedBody();
    const { rowElement } = renderPane({
      isOutputVirtualized: true,
      isOutputScrollSeeking: true,
      selectionHeldRange: { startIndex: 1, endIndex: 1 },
      virtualRows,
      virtualizedTotalSize: 200,
    });
    expect(
      rowElement("stub").querySelector("[data-placeholder-reason]")
    ).toBeNull();
  });

  it("labels a seek placeholder as rendering", () => {
    seedBody();
    const { rowElement } = renderPane({
      isOutputVirtualized: true,
      isOutputScrollSeeking: true,
      virtualRows,
      virtualizedTotalSize: 200,
      bookmarksByRowKey: new Map([["stub", bookmark]]),
    });
    const placeholder = rowElement("stub").querySelector<HTMLElement>(
      "[data-placeholder-reason]"
    );
    expect(placeholder?.dataset.placeholderReason).toBe("rendering");
    expect(placeholder?.textContent).toContain("Rendering");
    expect(
      rowElement("stub")
        .querySelector("[data-output-bookmark-outline]")
        ?.getAttribute("style")
    ).toContain("border: 2px solid var(--vscode-terminal-ansiCyan)");
  });

  it("renders stub rows the same way on the non-virtualized path", () => {
    const measureStaticRowElement = vi.fn();
    const { rowElement } = renderPane({
      isOutputVirtualized: false,
      nonVirtualRows: ROWS,
      bookmarksByRowKey: new Map([["stub", bookmark]]),
      measureStaticRowElement,
    });
    const placeholder = rowElement("stub").querySelector<HTMLElement>(
      "[data-placeholder-reason]"
    );
    expect(placeholder?.dataset.placeholderReason).toBe("loading");
    // No virtual item here: the row's own estimate sizes it.
    expect(placeholder?.style.height).toBe("123px");
    expect(
      rowElement("stub")
        .querySelector("[data-output-bookmark-outline]")
        ?.getAttribute("style")
    ).toContain("border: 2px solid var(--vscode-terminal-ansiCyan)");
    expect(measuredKeys(measureStaticRowElement)).toEqual(["text"]);
  });
});
