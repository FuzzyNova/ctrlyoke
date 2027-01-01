import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OutputSection } from "@components/layout/OutputSection";
import { useSettingsStore } from "@store/settingsStore";
import { useTerminalStore } from "@store/terminalStore";
import { useUiStore } from "@store/uiStore";
import { runViewAddress } from "../../fixtures/viewAddresses";
import { useWorkflowStore } from "@store/workflowStore";
import {
  CLI_EVENT_TYPES,
  OUTPUT_ROW_KINDS,
  OUTPUT_TABS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { getOutputFilterEntry } from "@store/uiStore";

const applyScrollTargetSpy = vi.fn();
const setScrollTargetSpy = vi.fn();
const scrollToRowIndexSpy = vi.fn();
let outputMessages: unknown[] = [];
const closeFindSpy = vi.fn();
const openFindSpy = vi.fn();
let outputWidth = 1200;
let resizeObserverCallback: (() => void) | null = null;
let outputFindIsOpen = false;
let outputRows: Array<Record<string, unknown>> = [{ key: "row-1" }];
let outputAttemptsByTarget = new Map<
  string,
  Array<{ key: string; label: string; latestTimestampMs: number }>
>();
let minimapSteps: Array<{ key: string; label: string; hidden: boolean }> = [];
const facetsEnabledCalls: boolean[] = [];
// The external request each render handed to useOutputFind.
const findRequests: unknown[] = [];
// OutputSection's key when no workflow is displayed.
const SHELL_WORKFLOW_ID = "_shell";
let outputIsVirtualized = false;
let outputVirtualRows: Array<{ index: number }> = [];

vi.mock("@hooks/useVsCodeApi", () => ({
  getVsCodeApi: () => null,
}));

vi.mock("@hooks/useElementNarrow", () => ({
  useElementNarrow: () => [vi.fn(), false] as const,
  useElementResizeActivity: () => {
    const ref = React.useCallback(() => {}, []);
    return [ref, false] as const;
  },
  useElementTier: <Tier extends string | number | boolean>(
    resolveTier: (width: number) => Tier,
    initialTier: Tier
  ) => {
    const [tier, setTier] = React.useState(initialTier);
    const ref = React.useCallback(
      (node: HTMLDivElement | null) => {
        if (!node) return;
        const update = () =>
          setTier(resolveTier(node.getBoundingClientRect().width));
        update();
        resizeObserverCallback = update;
      },
      [resolveTier]
    );
    return [ref, tier] as const;
  },
}));

vi.mock("@hooks/useOutputExport", () => ({
  useOutputExport: () => ({
    modalOpen: false,
    includeCommand: false,
    includeMetadata: false,
    isStandaloneMode: false,
    stepRange: "",
    stepRangeError: null,
    totalCliSteps: 0,
    openModal: vi.fn(),
    closeModal: vi.fn(),
    confirmExport: vi.fn(),
    setIncludeCommand: vi.fn(),
    setIncludeMetadata: vi.fn(),
    updateStepRange: vi.fn(),
  }),
}));

vi.mock("@hooks/useOutputMinimapModel", () => ({
  useOutputMinimapModel: ({
    bookmarkPlacements = [],
  }: {
    bookmarkPlacements?: { bookmark: { id: string } }[];
  }) => ({
    minimapSteps,
    stepScrollFractions: new Map(),
    minimapBookmarks: bookmarkPlacements.map(({ bookmark }) => ({
      key: bookmark.id,
    })),
  }),
}));

vi.mock("@hooks/useOutputNavigation", () => ({
  useOutputNavigation: () => ({
    navigationController: {
      scrollToRowIndex: scrollToRowIndexSpy,
      scrollToTarget: vi.fn(),
      scrollToAttempt: vi.fn(),
      isNavigationPending: () => false,
    },
    navigationPendingRowIndex: null,
  }),
}));

vi.mock("@hooks/useOutputRowsModel", () => ({
  useOutputRowsModel: () => ({
    allMessages: outputMessages,
    attemptKeyOf: () => "queue:1:run0:attempt0",
    attemptsByTarget: outputAttemptsByTarget,
    contentRowCount: 4,
    visibleContentRowCount: 3,
    rows: outputRows,
    uniqueStepTargets: [],
    stepOutputsMap: new Map(),
    lastCliIndexPerStep: new Map(),
    firstRowIndexByTarget: new Map(),
    anyDiffCollapsed: false,
    bashExpansionState: new Map(),
    handleDiffCollapsedChange: vi.fn(),
    handleDiffGapExpand: vi.fn(),
    handleToolCallExpansionChange: vi.fn(),
    handleBashExpansionChange: vi.fn(),
  }),
}));

vi.mock("@hooks/useOutputScrollSeek", () => ({
  useOutputScrollSeek: () => ({
    outputOverscan: 6,
    outputOverscanRef: { current: 6 },
    renderedScrollSeekIndices: new Set<number>(),
    scheduleOverscanRestore: vi.fn(),
    scrollSeekPlaceholderActive: false,
    scrollSeekPlaceholderRef: { current: false },
    scrollSeekRestoreRequestedAtRef: { current: null },
    scrollSeekSettlingUntilRef: { current: null },
    updateScrollSeekForScroll: () => ({
      isFastScroll: false,
      rawFastScroll: false,
      scrollDeltaPx: 0,
      scrollGapMs: 0,
      scrollVelocityPxMs: 0,
      suppressedFastScroll: false,
    }),
    handleWheel: vi.fn(),
    handleTouchStart: vi.fn(),
    handleTouchMove: vi.fn(),
    handleTouchEnd: vi.fn(),
  }),
}));

vi.mock("@hooks/useOutputScrollTarget", () => ({
  useOutputScrollTarget: () => ({
    applyScrollTarget: applyScrollTargetSpy,
    scheduleScrollTargetCommit: vi.fn(),
    setCurrentScrollTarget: setScrollTargetSpy,
  }),
}));

vi.mock("@hooks/useOutputUndoActions", () => ({
  useOutputUndoActions: () => ({
    closeMinimapDialog: vi.fn(),
    closeWorkflowDialog: vi.fn(),
    handleFileUndo: vi.fn(),
    handlePromptView: vi.fn(),
    handleWorkflowView: vi.fn(),
    minimapDialogState: null,
    openMinimapDialog: vi.fn(),
    workflowDialogState: null,
    workflowChangeSummary: {
      total: 0,
      undoable: 0,
      undone: 0,
      blocked: 0,
      label: "View 0 changes",
      compactLabel: "View 0",
      title: "0 files changed",
    },
  }),
}));

vi.mock("@hooks/useOutputVirtualization", () => ({
  useOutputVirtualization: () => ({
    clearMeasurements: vi.fn(),
    getRowEstimateStats: vi.fn(() => []),
    hasPendingMeasurements: () => false,
    handleOutputProfilerRender: vi.fn(),
    invalidateMeasuredRow: vi.fn(),
    invalidateMeasuredRowForUserResize: vi.fn(),
    isNonVirtualOutputStaging: false,
    isOutputScrollSeeking: false,
    isOutputVirtualized: outputIsVirtualized,
    measureRowElement: vi.fn(),
    measureStaticRowElement: vi.fn(),
    measurementVersion: 0,
    measurementVersionRef: { current: 0 },
    nonVirtualRows: [{ key: "row-1" }],
    nonVirtualSpacerHeight: 0,
    rowLayout: {
      totalSize: 0,
      rowStartsByIndex: [],
      rowStartsByKey: new Map(),
      rowSizesByKey: new Map(),
    },
    rowVirtualizer: {
      getTotalSize: () => 0,
      getVirtualItems: () => [],
      measurementsCache: [],
      scrollToIndex: vi.fn(),
    },
    rowsRef: { current: [{ key: "row-1" }] },
    schedulePendingMeasurementFlush: vi.fn(),
    virtualRows: outputVirtualRows,
  }),
}));

vi.mock("@hooks/useOutputFind", () => ({
  useOutputFind: (_rows: unknown, _reveal: unknown, request: unknown) => {
    findRequests.push(request);
    return {
      state: { isOpen: outputFindIsOpen, query: "", caseSensitive: false },
      setState: vi.fn(),
      open: openFindSpy,
      close: closeFindSpy,
      search: vi.fn(),
      navigate: vi.fn(),
      handleKeyDown: vi.fn(),
      rowDecorations: new Map(),
      activeMatch: null,
    };
  },
}));

vi.mock("@utils/createAnimationFrameResizeObserver", () => ({
  createAnimationFrameResizeObserver: (callback: () => void) => {
    resizeObserverCallback = callback;
    return {
      observer: {
        observe: vi.fn(),
      },
      disconnect: vi.fn(),
    };
  },
}));

vi.mock("@components/output", () => ({
  OutputFindBar: () => null,
}));

vi.mock("@components/output/OutputMinimap", () => ({
  OutputMinimap: () => null,
}));

vi.mock("@components/output/TerminalView", () => ({
  TerminalView: () => null,
}));

vi.mock("@components/layout/output-section/ExportOutputModal", () => ({
  ExportOutputModal: () => null,
}));

vi.mock("@components/layout/output-section/OutputSectionHeader", () => ({
  OutputSectionHeader: ({
    isFindOpen,
    isFilterDrawerOpen,
    isFocusMode,
    onToggleFind,
    onToggleFilterDrawer,
    onToggleCollapse,
    onToggleFocusMode,
    terminalExecutionRunLabel,
  }: {
    isFindOpen: boolean;
    isFilterDrawerOpen: boolean;
    isFocusMode: boolean;
    onToggleFind: () => void;
    onToggleFilterDrawer: () => void;
    onToggleCollapse: () => void;
    onToggleFocusMode: () => void;
    terminalExecutionRunLabel: string | null;
  }) => (
    <>
      <button type="button" aria-pressed={isFindOpen} onClick={onToggleFind}>
        Toggle output find
      </button>
      <button
        type="button"
        aria-label="Filter output"
        aria-pressed={isFilterDrawerOpen}
        data-output-filter-trigger=""
        onClick={onToggleFilterDrawer}
      >
        Toggle output filters
      </button>
      <button type="button" onClick={onToggleCollapse}>
        Collapse output
      </button>
      <button
        type="button"
        aria-label={isFocusMode ? "Exit focus mode" : "Focus mode"}
        aria-pressed={isFocusMode}
        onClick={onToggleFocusMode}
      >
        Toggle focus mode
      </button>
      {terminalExecutionRunLabel && (
        <span data-testid="terminal-execution-run-label">
          {terminalExecutionRunLabel}
        </span>
      )}
    </>
  ),
}));

vi.mock("@hooks/useOutputFilterFacets", () => ({
  useOutputFilterFacets: (
    _messages: unknown,
    _steps: unknown,
    _children: unknown,
    enabled: boolean
  ) => {
    facetsEnabledCalls.push(enabled);
    return {
      kinds: new Map(),
      childAttempts: [],
      subagents: enabled
        ? [
            {
              groupKey: "outer",
              name: "Outer",
              handle: "Step 2 · #1",
              ordinal: "1",
              stepLabel: "Step 2",
              depth: 1,
              state: "running",
              rowCount: 1,
              targetKey: "queue:1",
            },
            {
              groupKey: "inner",
              name: "Inner",
              handle: "Step 2 · #1.1",
              ordinal: "1.1",
              stepLabel: "Step 2",
              depth: 2,
              state: "running",
              rowCount: 1,
              targetKey: "queue:1",
              attemptKey: "queue:1:run0:attempt1",
            },
          ]
        : [],
    };
  },
}));

vi.mock("@components/output/OutputFilterDrawer", () => ({
  OutputFilterDrawer: ({
    contentRowCount,
    visibleContentRowCount,
    closing,
    onAnimationEnd,
    onClose,
    onScrollToSubagent,
    steps,
  }: {
    contentRowCount: number;
    visibleContentRowCount: number;
    closing?: boolean;
    onAnimationEnd?: React.AnimationEventHandler<HTMLElement>;
    onClose: () => void;
    onScrollToSubagent: (groupKey: string) => void;
    steps: Array<{
      key: string;
      label: string;
      hidden: boolean;
      attempts?: Array<{ key: string; label: string; hidden: boolean }>;
    }>;
  }) => (
    <div
      data-testid="output-filter-drawer"
      data-closing={closing ? "true" : undefined}
      onAnimationEnd={onAnimationEnd}
    >
      {visibleContentRowCount} of {contentRowCount}
      <div
        data-testid="filter-drawer-steps"
        data-hidden-steps={steps
          .filter((step) => step.hidden)
          .map((step) => step.key)
          .join(",")}
      >
        {steps
          .map(
            (step) =>
              `${step.label}: ${step.attempts?.map((attempt) => `${attempt.label}${attempt.hidden ? " (hidden)" : ""}`).join(", ") ?? "single"}`
          )
          .join(";")}
      </div>
      <button type="button" onClick={onClose}>
        Close drawer
      </button>
      <button type="button" onClick={() => onScrollToSubagent("inner")}>
        Go to inner
      </button>
    </div>
  ),
}));

/**
 * Ends an animation on `element` as React sees it. jsdom has no
 * `AnimationEvent`, so React listens for the prefixed `webkitAnimationEnd`
 * there, and `fireEvent.animationEnd` (an unprefixed `animationend`) never
 * reaches an `onAnimationEnd` handler.
 */
function endAnimation(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new Event("webkitAnimationEnd", { bubbles: true }));
  });
}

/** Plays the drawer's slide-up exit to its end, which unmounts it. */
function finishFilterDrawerExit(): void {
  const drawer = screen.getByTestId("output-filter-drawer");
  expect(drawer).toHaveAttribute("data-closing", "true");
  endAnimation(drawer);
}

vi.mock("@components/layout/output-section/OutputPane", () => ({
  OutputPane: ({
    outputRef,
    showVirtualizationOverlay,
    runBanner,
    minimapBookmarks,
    onMinimapBookmarkClick,
  }: {
    minimapBookmarks?: { key: string; dimmed: boolean }[];
    onMinimapBookmarkClick?: (bookmarkId: string) => void;
    outputRef: React.RefCallback<HTMLDivElement>;
    showVirtualizationOverlay: boolean;
    runBanner?: {
      runId: number;
      executionState: string;
      tokenTotals?: { total: number };
    };
  }) => (
    <>
      <div
        ref={(node) => {
          if (!node) {
            outputRef(null);
            return;
          }
          Object.defineProperty(node, "getBoundingClientRect", {
            configurable: true,
            value: () => ({ width: outputWidth }),
          });
          outputRef(node);
        }}
        data-testid="output-pane"
        data-virtualization-overlay={showVirtualizationOverlay}
      />
      {minimapBookmarks?.map(({ key }) => (
        <button
          key={key}
          type="button"
          onClick={() => onMinimapBookmarkClick?.(key)}
        >
          Flag {key}
        </button>
      ))}
      {runBanner && (
        <span
          data-testid="run-banner"
          data-run-id={runBanner.runId}
          data-execution-state={runBanner.executionState}
        >
          {runBanner.tokenTotals?.total}
        </span>
      )}
    </>
  ),
}));

vi.mock("@components/layout/output-section/OutputUndoDialogs", () => ({
  OutputUndoDialogs: () => null,
}));

vi.mock("@utils/panelAnimation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@utils/panelAnimation")>()),
  triggerPanelAnimation: vi.fn(),
}));

vi.mock("@hooks/useOutputContextMenu", () => ({
  useOutputContextMenu: () => ({
    openContextMenu: vi.fn(),
    outputContextMenuPortal: null,
  }),
}));

vi.mock("@hooks/useLongPress", () => ({
  useLongPress: () => ({
    onTouchStart: vi.fn(),
    onTouchMove: vi.fn(),
    onTouchEnd: vi.fn(),
    onTouchCancel: vi.fn(),
  }),
}));

vi.mock("@utils/outputProjection", () => ({
  getTargetKey: (target: { kind: string; index: number }) =>
    `${target.kind}:${target.index}`,
  toOutputMessageTarget: (target: { kind: string; stepIndex?: number }) => ({
    kind: target.kind,
    index: target.stepIndex,
  }),
}));

vi.mock("@utils/performanceProfiler", () => ({
  getProfilerState: () => ({ enabled: false, slowThresholdMs: 50 }),
  logProfilerEvent: vi.fn(),
  measurePhase: (_name: string, _meta: unknown, run: () => unknown) => run(),
  shouldLogScrollFrame: () => false,
  shouldLogScrollAttribution: () => false,
}));

vi.mock("@utils/logger", () => ({
  WebviewLog: { debug: vi.fn(), trace: vi.fn() },
}));

vi.mock("@utils/outputDom", () => ({
  captureViewportRowAnchor: vi.fn(() => null),
  getResizeObserverEntryHeight: vi.fn(() => null),
}));

function resetStores() {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useTerminalStore.setState({ sessions: {}, activeSessionIds: {} });
  useUiStore.setState({
    outputCollapsed: false,
    editorCollapsed: false,
    loadedWorkflows: [],
    activeWorkflowId: null,
  });
}

describe("OutputSection", () => {
  beforeEach(() => {
    resetStores();
    applyScrollTargetSpy.mockReset();
    setScrollTargetSpy.mockReset();
    scrollToRowIndexSpy.mockReset();
    outputMessages = [];
    closeFindSpy.mockReset();
    openFindSpy.mockReset();
    outputWidth = 1200;
    outputFindIsOpen = false;
    outputRows = [{ key: "row-1" }];
    outputAttemptsByTarget = new Map();
    minimapSteps = [];
    facetsEnabledCalls.length = 0;
    findRequests.length = 0;
    outputIsVirtualized = false;
    outputVirtualRows = [];
    resizeObserverCallback = null;
  });

  it("does not restore the rendering overlay for an appended virtual row", () => {
    outputRows = Array.from({ length: 20 }, (_, index) => ({
      key: `row-${index}`,
    }));
    outputIsVirtualized = true;
    outputVirtualRows = [{ index: 0 }];

    const { rerender } = render(<OutputSection />);
    expect(screen.getByTestId("output-pane")).toHaveAttribute(
      "data-virtualization-overlay",
      "false"
    );

    outputRows = [...outputRows, { key: "row-20" }];
    outputVirtualRows = [];
    rerender(<OutputSection />);

    expect(screen.getByTestId("output-pane")).toHaveAttribute(
      "data-virtualization-overlay",
      "false"
    );
  });

  it("shows the rendering overlay only once the first virtual range has been pending for a while", () => {
    vi.useFakeTimers();
    try {
      outputRows = Array.from({ length: 20 }, (_, index) => ({
        key: `row-${index}`,
      }));
      outputIsVirtualized = true;

      render(<OutputSection />);

      // A wait that resolves within a few frames must never flash it.
      expect(screen.getByTestId("output-pane")).toHaveAttribute(
        "data-virtualization-overlay",
        "false"
      );

      act(() => {
        vi.advanceTimersByTime(500);
      });

      expect(screen.getByTestId("output-pane")).toHaveAttribute(
        "data-virtualization-overlay",
        "true"
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips width-change scroll restoration while collapsing the output pane", () => {
    render(<OutputSection />);

    expect(
      screen.getByRole("button", { name: "Collapse output" })
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Collapse output" }));
    outputWidth = 0;

    act(() => {
      resizeObserverCallback?.();
    });

    expect(useUiStore.getState().outputCollapsed).toBe(true);
    expect(applyScrollTargetSpy).not.toHaveBeenCalledWith("width-change");
  });

  it("expands the collapsed output pane from Space", async () => {
    const user = userEvent.setup();
    render(<OutputSection />);

    fireEvent.click(screen.getByRole("button", { name: "Collapse output" }));

    const expandButton = screen.getByRole("button", {
      name: "Expand output",
    });
    expandButton.focus();
    await user.keyboard(" ");

    expect(useUiStore.getState().outputCollapsed).toBe(false);
  });

  it("routes live auto-scroll through the shared scroll target", () => {
    render(<OutputSection />);

    expect(applyScrollTargetSpy).toHaveBeenCalledWith("auto-scroll");
  });

  it("opens and closes output find from the header toggle", () => {
    const { unmount } = render(<OutputSection />);
    const findButton = screen.getByRole("button", {
      name: "Toggle output find",
    });

    fireEvent.click(findButton);
    expect(openFindSpy).toHaveBeenCalledOnce();
    expect(closeFindSpy).not.toHaveBeenCalled();

    outputFindIsOpen = true;
    unmount();
    render(<OutputSection />);

    const openFindButton = screen.getByRole("button", {
      name: "Toggle output find",
    });
    expect(openFindButton).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(openFindButton);
    expect(closeFindSpy).toHaveBeenCalledOnce();
  });

  it("opens and closes the filter drawer from the header Filter button", () => {
    render(<OutputSection />);
    const filterButton = screen.getByRole("button", { name: "Filter output" });
    expect(screen.queryByTestId("output-filter-drawer")).toBeNull();

    fireEvent.click(filterButton);
    expect(screen.getByTestId("output-filter-drawer")).toHaveTextContent(
      "3 of 4"
    );
    expect(filterButton).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(filterButton);
    expect(filterButton).toHaveAttribute("aria-pressed", "false");
    finishFilterDrawerExit();
    expect(screen.queryByTestId("output-filter-drawer")).toBeNull();

    fireEvent.click(filterButton);
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    finishFilterDrawerExit();
    expect(screen.queryByTestId("output-filter-drawer")).toBeNull();
  });

  it("passes step attempts to the drawer in output order", () => {
    minimapSteps = [{ key: "queue:0", label: "Step 1", hidden: false }];
    outputAttemptsByTarget = new Map([
      [
        "queue:0",
        [
          {
            key: "attempt:initial",
            label: "Initial Attempt",
            latestTimestampMs: 1,
          },
          { key: "attempt:retry1", label: "Retry 1", latestTimestampMs: 2 },
          { key: "attempt:retry2", label: "Retry 2", latestTimestampMs: 3 },
        ],
      ],
    ]);
    render(<OutputSection />);
    fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
    expect(screen.getByTestId("filter-drawer-steps")).toHaveTextContent(
      "Step 1: Initial Attempt, Retry 1, Retry 2"
    );
  });

  it("marks every attempt of a hidden step as hidden in the drawer", () => {
    minimapSteps = [{ key: "queue:0", label: "Step 1", hidden: true }];
    outputAttemptsByTarget = new Map([
      [
        "queue:0",
        ["Initial Attempt", "Retry 1"].map((label) => ({
          key: label,
          label,
          latestTimestampMs: 1,
        })),
      ],
    ]);
    render(<OutputSection />);
    fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
    expect(screen.getByTestId("filter-drawer-steps")).toHaveTextContent(
      "Step 1: Initial Attempt (hidden), Retry 1 (hidden)"
    );
  });

  it("marks a step as hidden when its only attempt left is hidden", () => {
    minimapSteps = [{ key: "queue:0", label: "Step 1", hidden: false }];
    outputAttemptsByTarget = new Map([
      [
        "queue:0",
        [{ key: "attempt:0", label: "Initial Attempt", latestTimestampMs: 1 }],
      ],
    ]);
    // Hidden beside a second attempt that a rewind has since removed.
    useUiStore
      .getState()
      .setOutputAttemptHidden(
        SHELL_WORKFLOW_ID,
        "queue:0",
        "attempt:0",
        ["attempt:0", "attempt:1"],
        true
      );
    render(<OutputSection />);
    fireEvent.click(screen.getByRole("button", { name: /^Filter output/ }));
    expect(screen.getByTestId("filter-drawer-steps")).toHaveAttribute(
      "data-hidden-steps",
      "queue:0"
    );
  });

  it("keeps the drawer through its exit and cancels the exit on reopen", () => {
    render(<OutputSection />);
    const filterButton = screen.getByRole("button", { name: "Filter output" });
    fireEvent.click(filterButton);
    fireEvent.click(filterButton);
    expect(screen.getByTestId("output-filter-drawer")).toHaveAttribute(
      "data-closing",
      "true"
    );

    fireEvent.click(filterButton);
    const drawer = screen.getByTestId("output-filter-drawer");
    expect(drawer).not.toHaveAttribute("data-closing");
    // An animation end while open (its enter) does not unmount it.
    endAnimation(drawer);
    expect(screen.getByTestId("output-filter-drawer")).toBeInTheDocument();
  });

  it("does not compute facets until the drawer opens", () => {
    render(<OutputSection />);
    expect(facetsEnabledCalls.length).toBeGreaterThan(0);
    expect(facetsEnabledCalls.every((enabled) => !enabled)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
    expect(facetsEnabledCalls[facetsEnabledCalls.length - 1]).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
    // Facets stay while the drawer slides away, so it keeps its content.
    expect(facetsEnabledCalls[facetsEnabledCalls.length - 1]).toBe(true);
    finishFilterDrawerExit();
    expect(facetsEnabledCalls[facetsEnabledCalls.length - 1]).toBe(false);
  });

  it("hides the filter drawer on the Terminal tab and restores it with the Output tab", () => {
    render(<OutputSection />);
    fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
    expect(screen.getByTestId("output-filter-drawer")).toBeInTheDocument();

    act(() => {
      useUiStore
        .getState()
        .setActiveOutputTab(SHELL_WORKFLOW_ID, OUTPUT_TABS.TERMINAL);
    });
    finishFilterDrawerExit();
    expect(screen.queryByTestId("output-filter-drawer")).toBeNull();

    act(() => {
      useUiStore
        .getState()
        .setActiveOutputTab(SHELL_WORKFLOW_ID, OUTPUT_TABS.OUTPUT);
    });
    expect(screen.getByTestId("output-filter-drawer")).toBeInTheDocument();
  });

  it("returns focus to the Filter button when the drawer closes", () => {
    render(<OutputSection />);
    const filterButton = screen.getByRole("button", { name: "Filter output" });
    fireEvent.click(filterButton);
    fireEvent.click(screen.getByRole("button", { name: "Close drawer" }));
    expect(filterButton).toHaveFocus();
  });

  describe("going to a subagent whose card is not rendered", () => {
    const spawnCard = {
      key: "spawn-inner",
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      spawnGroups: [{ groupKey: "inner" }],
    };

    const subagentScrolls = () =>
      setScrollTargetSpy.mock.calls.filter(
        ([, reason]) => reason === "subagent-visibility"
      );

    function addressKey(): string {
      return SHELL_WORKFLOW_ID;
    }

    it.each([
      ["a hidden step", true],
      ["a hidden attempt", false],
    ])("shows only the card's attempt of %s", (_name, wholeStep) => {
      const keys = [0, 1, 2].map((index) => `queue:1:run0:attempt${index}`);
      outputAttemptsByTarget = new Map([
        [
          "queue:1",
          keys.map((key) => ({ key, label: key, latestTimestampMs: 1 })),
        ],
      ]);
      const ui = useUiStore.getState();
      if (wholeStep) {
        ui.toggleHiddenOutputTarget(addressKey(), "queue:1");
      } else {
        ui.setOutputAttemptHidden(addressKey(), "queue:1", keys[1], keys, true);
      }
      render(<OutputSection />);
      fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
      fireEvent.click(screen.getByRole("button", { name: "Go to inner" }));

      const entry = getOutputFilterEntry(
        useUiStore.getState().outputFilters,
        addressKey()
      );
      expect(entry.hiddenTargetKeys).toEqual([]);
      expect(entry.hiddenAttemptKeys).toEqual(
        wholeStep ? [keys[0], keys[2]] : []
      );
    });

    it("un-hides its step and scrolls once the card renders", () => {
      useUiStore.getState().toggleHiddenOutputTarget(addressKey(), "queue:1");
      render(<OutputSection />);
      fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
      fireEvent.click(screen.getByRole("button", { name: "Go to inner" }));

      expect(
        getOutputFilterEntry(useUiStore.getState().outputFilters, addressKey())
          .hiddenTargetKeys
      ).toEqual([]);

      // The rebuilt rows now carry the card.
      outputRows = [{ key: "row-1" }, spawnCard];
      // OutputSection is memoized, so any store write it reads re-renders it.
      act(() => {
        useUiStore.getState().toggleHiddenOutputTarget(addressKey(), "queue:9");
      });
      expect(setScrollTargetSpy).toHaveBeenCalledWith(
        { kind: "row", rowKey: "spawn-inner", viewportOffsetPx: 0 },
        "subagent-visibility"
      );
    });

    it("un-hides a hidden ancestor subagent, not the subagent itself", () => {
      useUiStore.getState().toggleHiddenSubagent(addressKey(), "outer");
      useUiStore.getState().toggleHiddenSubagent(addressKey(), "inner");
      render(<OutputSection />);
      fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
      fireEvent.click(screen.getByRole("button", { name: "Go to inner" }));

      expect(
        getOutputFilterEntry(useUiStore.getState().outputFilters, addressKey())
          .hiddenSubagentKeys
      ).toEqual(["inner"]);
    });

    it("scrolls straight to a card that is already rendered", () => {
      outputRows = [{ key: "row-1" }, spawnCard];
      render(<OutputSection />);
      fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
      fireEvent.click(screen.getByRole("button", { name: "Go to inner" }));
      expect(subagentScrolls()).toHaveLength(1);
    });

    it("changes nothing when nothing is hiding the card", () => {
      render(<OutputSection />);
      fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
      fireEvent.click(screen.getByRole("button", { name: "Go to inner" }));
      expect(subagentScrolls()).toHaveLength(0);
      expect(useUiStore.getState().outputFilters).toEqual({});
    });
  });

  describe("going to a subagent whose card is inside a collapsed stub", () => {
    const spawnCard = {
      key: "spawn-inner",
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      spawnGroups: [{ groupKey: "inner" }],
    };
    const stub = {
      key: "spawn-inner:filtered",
      rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
      expanded: false,
      target: { kind: "queue", index: 1 },
      hiddenRows: [spawnCard],
    };

    it("expands that stub and leaves the subagent hide alone", () => {
      outputRows = [{ key: "row-1" }, stub];
      useUiStore.getState().toggleHiddenSubagent(SHELL_WORKFLOW_ID, "outer");
      render(<OutputSection />);
      fireEvent.click(screen.getByRole("button", { name: "Filter output" }));
      fireEvent.click(screen.getByRole("button", { name: "Go to inner" }));

      const entry = getOutputFilterEntry(
        useUiStore.getState().outputFilters,
        SHELL_WORKFLOW_ID
      );
      expect(entry.expandedHiddenRunKeys).toEqual([stub.key]);
      expect(entry.hiddenSubagentKeys).toEqual(["outer"]);
    });
  });

  describe("going to a bookmark", () => {
    const target = { kind: "queue", index: 1 };
    const eventRow = {
      key: "event",
      target,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      sequence: 7,
      eventIndex: 0,
      event: { type: CLI_EVENT_TYPES.TEXT, data: { text: "hello" } },
    };
    const otherRow = { key: "other", target, rowKind: "cli-header" };

    beforeEach(() => {
      useWorkflowStore
        .getState()
        .setOutputBookmarks(runViewAddress("w", "run-1"), [
          {
            id: "b1",
            color: "orange",
            createdAt: 1,
            anchor: {
              sequence: 7,
              eventIndex: 0,
              eventType: CLI_EVENT_TYPES.TEXT,
              snippet: "hello",
            },
          },
        ]);
    });

    const clickFlag = () =>
      fireEvent.click(screen.getByRole("button", { name: "Flag b1" }));

    /** The rows a reveal rebuilds; any store write re-renders the section. */
    const rebuildRows = (rows: { key: string }[]) => {
      outputRows = rows;
      act(() => {
        useUiStore.getState().toggleHiddenOutputTarget("unrelated", "queue:9");
      });
    };

    const expectScrolledTo = (rowIndex: number) => {
      expect(scrollToRowIndexSpy).toHaveBeenCalledTimes(1);
      expect(scrollToRowIndexSpy).toHaveBeenCalledWith(rowIndex, {
        topInsetPx: 0,
      });
    };

    const filterEntry = () =>
      getOutputFilterEntry(
        useUiStore.getState().outputFilters,
        SHELL_WORKFLOW_ID
      );

    it("scrolls to a rendered event", () => {
      outputRows = [otherRow, eventRow];
      render(<OutputSection />);
      clickFlag();
      expectScrolledTo(1);
    });

    it("opens the stub holding the event, then scrolls", () => {
      const stub = {
        key: "event:filtered",
        target,
        rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
        hiddenRows: [eventRow],
      };
      outputRows = [stub];
      render(<OutputSection />);
      clickFlag();
      expect(filterEntry().expandedHiddenRunKeys).toEqual([stub.key]);
      expect(scrollToRowIndexSpy).not.toHaveBeenCalled();

      rebuildRows([otherRow, eventRow]);
      expectScrolledTo(1);
    });

    it("shows a hidden step, then the stub inside it, then scrolls", () => {
      outputMessages = [{ target, sequence: 7 }];
      useUiStore
        .getState()
        .toggleHiddenOutputTarget(SHELL_WORKFLOW_ID, "queue:1");
      const hiddenStep = {
        key: "queue:1:hidden",
        target,
        rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
        attemptKey: "queue:1:run0:attempt0",
      };
      outputRows = [hiddenStep];
      render(<OutputSection />);
      clickFlag();
      expect(filterEntry().hiddenTargetKeys).toEqual([]);

      const stub = {
        key: "event:filtered",
        target,
        rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
        hiddenRows: [eventRow],
      };
      rebuildRows([stub]);
      expect(filterEntry().expandedHiddenRunKeys).toEqual([stub.key]);

      rebuildRows([otherRow, eventRow]);
      expectScrolledTo(1);
    });

    it("gives up when the rebuilt rows lack the event", () => {
      const stub = {
        key: "event:filtered",
        target,
        rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
        hiddenRows: [eventRow],
      };
      outputRows = [stub];
      render(<OutputSection />);
      clickFlag();

      rebuildRows([otherRow]);
      // The event turning up later must not move the pane.
      rebuildRows([otherRow, eventRow]);
      expect(scrollToRowIndexSpy).not.toHaveBeenCalled();
    });

    it("draws no flag for an event that is nowhere", () => {
      outputRows = [otherRow];
      render(<OutputSection />);
      expect(
        screen.queryByRole("button", { name: "Flag b1" })
      ).not.toBeInTheDocument();
    });
  });

  describe("a pending find request from history search", () => {
    const target = { kind: "queue", index: 0 };
    const hiddenResponse = {
      key: "hidden-response",
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target,
      text: "the needle is here",
    };
    const stub = (key: string, rowTarget = target) => ({
      key,
      rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
      expanded: false,
      target: rowTarget,
      hiddenRows: [hiddenResponse],
    });
    const request = {
      query: "needle",
      preferredTarget: { kind: "queue", stepIndex: 0 } as const,
    };

    it("expands only the stub holding the hit and holds the request until rows rebuild", () => {
      outputRows = [
        stub("a:filtered"),
        stub("b:filtered", { kind: "queue", index: 1 }),
      ];
      useUiStore.getState().setPendingFindRequest(request);
      render(<OutputSection />);

      const entry = getOutputFilterEntry(
        useUiStore.getState().outputFilters,
        SHELL_WORKFLOW_ID
      );
      expect(entry.expandedHiddenRunKeys).toEqual(["a:filtered"]);
      // Kept, and not yet handed to find: the match row does not exist.
      expect(useUiStore.getState().pendingFindRequest).toEqual(request);
      expect(findRequests.every((value) => value === null)).toBe(true);

      // The rebuilt rows show the hit; the request now reaches find once.
      outputRows = [
        { ...stub("a:filtered"), expanded: true, hiddenRows: undefined },
        hiddenResponse,
      ];
      act(() => {
        useUiStore.getState().setPendingFindRequest({ ...request });
      });
      expect(findRequests).toContainEqual(
        expect.objectContaining({ query: "needle" })
      );
      expect(useUiStore.getState().pendingFindRequest).toBeNull();
      expect(
        getOutputFilterEntry(
          useUiStore.getState().outputFilters,
          SHELL_WORKFLOW_ID
        ).expandedHiddenRunKeys
      ).toEqual(["a:filtered"]);
    });

    describe("in a hidden attempt", () => {
      const keys = [0, 1, 2].map((index) => `queue:0:run0:attempt${index}`);
      const resultIn = { ...request, runIndex: 0, attemptIndex: 1 };
      const filterEntry = () =>
        getOutputFilterEntry(
          useUiStore.getState().outputFilters,
          SHELL_WORKFLOW_ID
        );
      const hideStep = () =>
        useUiStore
          .getState()
          .toggleHiddenOutputTarget(SHELL_WORKFLOW_ID, "queue:0");
      const hideAttempt = (index: number) =>
        useUiStore
          .getState()
          .setOutputAttemptHidden(
            SHELL_WORKFLOW_ID,
            "queue:0",
            keys[index],
            keys,
            true
          );

      beforeEach(() => {
        outputAttemptsByTarget = new Map([
          [
            "queue:0",
            keys.map((key) => ({ key, label: key, latestTimestampMs: 1 })),
          ],
        ]);
        outputRows = [hiddenResponse];
      });

      it.each([
        [
          "shows only that attempt",
          () => [1, 2].forEach(hideAttempt),
          resultIn,
          [],
          [keys[2]],
        ],
        [
          "keeps a hidden step's other attempts hidden",
          hideStep,
          resultIn,
          [],
          [keys[0], keys[2]],
        ],
        [
          "shows the whole step for a result without an attempt",
          hideStep,
          request,
          [],
          [],
        ],
        [
          "shows every attempt for a result without one",
          () => hideAttempt(2),
          request,
          [],
          [],
        ],
        [
          "shows the whole step for an attempt that is not listed",
          hideStep,
          { ...request, runIndex: 3, attemptIndex: 0 },
          [],
          [],
        ],
      ])("%s", (_name, hide, pending, steps, attempts) => {
        hide();
        useUiStore.getState().setPendingFindRequest(pending);
        render(<OutputSection />);

        expect(filterEntry().hiddenTargetKeys).toEqual(steps);
        expect(filterEntry().hiddenAttemptKeys).toEqual(attempts);
        expect(findRequests).toContainEqual(
          expect.objectContaining({ query: "needle" })
        );
        expect(useUiStore.getState().pendingFindRequest).toBeNull();
      });

      it("shows the attempt before find gets the request", () => {
        hideStep();
        useUiStore.getState().setPendingFindRequest(resultIn);
        const hiddenAtRequest: boolean[] = [];
        const push = vi
          .spyOn(findRequests, "push")
          .mockImplementation((...values) => {
            if (values[0] !== null) {
              hiddenAtRequest.push(filterEntry().hiddenTargetKeys.length > 0);
            }
            return Array.prototype.push.apply(findRequests, values);
          });
        render(<OutputSection />);
        push.mockRestore();

        expect(hiddenAtRequest.length).toBeGreaterThan(0);
        expect(hiddenAtRequest).not.toContain(true);
      });

      it("leaves the attempt hidden when the reader hides it again", () => {
        hideAttempt(1);
        useUiStore.getState().setPendingFindRequest(resultIn);
        render(<OutputSection />);
        expect(filterEntry().hiddenAttemptKeys).toEqual([]);

        act(() => hideAttempt(1));

        expect(filterEntry().hiddenAttemptKeys).toEqual([keys[1]]);
      });
    });

    const attempt = { runIndex: 0, attemptIndex: 2 };
    const inAttempt = (key: string, attemptIndex: number) => ({
      ...hiddenResponse,
      key,
      runIndex: 0,
      attemptIndex,
    });
    const expandedStubs = () =>
      getOutputFilterEntry(
        useUiStore.getState().outputFilters,
        SHELL_WORKFLOW_ID
      ).expandedHiddenRunKeys;

    it.each([
      [
        "opens the stub holding the attempt, not the first one in the step",
        [
          { ...stub("a:filtered"), hiddenRows: [inAttempt("first", 0)] },
          { ...stub("b:filtered"), hiddenRows: [inAttempt("retry", 2)] },
        ],
        ["b:filtered"],
      ],
      [
        "opens the attempt's stub although another attempt's match is shown",
        [
          inAttempt("shown", 0),
          { ...stub("b:filtered"), hiddenRows: [inAttempt("retry", 2)] },
        ],
        ["b:filtered"],
      ],
      [
        "opens nothing when the attempt has a rendered match",
        [
          inAttempt("shown", 2),
          { ...stub("b:filtered"), hiddenRows: [inAttempt("retry", 2)] },
        ],
        [],
      ],
      [
        "falls back to the step's stub when the attempt has no match",
        [{ ...stub("a:filtered"), hiddenRows: [inAttempt("first", 0)] }],
        ["a:filtered"],
      ],
      [
        "opens nothing when only another attempt matches and it is shown",
        [
          inAttempt("shown", 0),
          { ...stub("a:filtered"), hiddenRows: [inAttempt("first", 0)] },
        ],
        [],
      ],
    ])("%s", (_name, rows, expanded) => {
      outputRows = rows;
      useUiStore.getState().setPendingFindRequest({ ...request, ...attempt });
      render(<OutputSection />);
      expect(expandedStubs()).toEqual(expanded);
    });

    it("hands the attempt to find", () => {
      outputRows = [inAttempt("shown", 2)];
      useUiStore.getState().setPendingFindRequest({ ...request, ...attempt });
      render(<OutputSection />);
      expect(findRequests).toContainEqual(expect.objectContaining(attempt));
    });

    it("hands find no attempt when the request has none", () => {
      outputRows = [hiddenResponse];
      useUiStore.getState().setPendingFindRequest(request);
      render(<OutputSection />);
      const handed = findRequests.filter((value) => value !== null);
      expect(handed.length).toBeGreaterThan(0);
      expect(handed[0]).not.toHaveProperty("runIndex");
      expect(handed[0]).not.toHaveProperty("attemptIndex");
    });

    it("does not touch the kind setting or other dimensions", () => {
      outputRows = [stub("a:filtered")];
      useUiStore.getState().toggleHiddenSubagent(SHELL_WORKFLOW_ID, "outer");
      useUiStore.getState().setPendingFindRequest(request);
      render(<OutputSection />);
      const entry = getOutputFilterEntry(
        useUiStore.getState().outputFilters,
        SHELL_WORKFLOW_ID
      );
      expect(entry.hiddenSubagentKeys).toEqual(["outer"]);
      expect(entry.hiddenTargetKeys).toEqual([]);
      expect(useUiStore.getState().outputHiddenKindsDraft).toBeNull();
    });

    it("expands nothing when a rendered row already holds the hit", () => {
      outputRows = [hiddenResponse, stub("a:filtered")];
      useUiStore.getState().setPendingFindRequest(request);
      render(<OutputSection />);
      expect(useUiStore.getState().outputFilters).toEqual({});
      expect(useUiStore.getState().pendingFindRequest).toBeNull();
    });

    it("never expands a stub for ordinary find without a pending request", () => {
      outputRows = [stub("a:filtered")];
      render(<OutputSection />);
      expect(useUiStore.getState().outputFilters).toEqual({});
      expect(findRequests.every((value) => value === null)).toBe(true);
    });

    it("expands nothing when no stub holds the hit", () => {
      outputRows = [{ ...hiddenResponse, text: "unrelated" }];
      useUiStore.getState().setPendingFindRequest(request);
      render(<OutputSection />);
      expect(useUiStore.getState().outputFilters).toEqual({});
      expect(useUiStore.getState().pendingFindRequest).toBeNull();
    });
  });

  it("routes Ctrl+F to output find while global settings are closed", () => {
    render(<OutputSection />);

    fireEvent.keyDown(window, { key: "f", ctrlKey: true });

    expect(openFindSpy).toHaveBeenCalledOnce();
  });

  it("toggles focus mode in the ui store from the header", () => {
    render(<OutputSection />);

    fireEvent.click(screen.getByRole("button", { name: "Focus mode" }));

    expect(useUiStore.getState().focusModeOpen).toBe(true);
    expect(
      screen.getByRole("button", { name: "Exit focus mode" })
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps the focus mode exit on the collapsed output bar", () => {
    useUiStore.setState({ outputCollapsed: true, focusModeOpen: true });
    render(<OutputSection />);

    expect(
      screen.getByRole("button", { name: "Expand output" })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Exit focus mode" }));

    expect(useUiStore.getState().focusModeOpen).toBe(false);
  });

  it("keeps the focus mode exit when both center panels are collapsed", () => {
    useUiStore.setState({
      outputCollapsed: true,
      editorCollapsed: true,
      focusModeOpen: true,
    });
    render(<OutputSection />);

    expect(
      screen.getByRole("button", { name: "Exit focus mode" })
    ).toBeInTheDocument();
  });

  it("shows no focus mode control on the collapsed bar outside focus mode", () => {
    useUiStore.setState({ outputCollapsed: true });
    render(<OutputSection />);

    expect(
      screen.queryByRole("button", { name: "Focus mode" })
    ).not.toBeInTheDocument();
  });

  it("labels terminal ownership with the exact executing run ID while viewing another run", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-historical" as never,
      },
      executionRunRef: "run-live",
      runSummaries: [
        {
          workflowKey: "workflow-1" as never,
          runRef: "run-live" as never,
          runDirectory: "/runs/workflow-1/run-live",
          runId: 1042,
          startedAt: 1042,
          executionState: "running" as never,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
        {
          workflowKey: "workflow-1" as never,
          runRef: "run-historical" as never,
          runDirectory: "/runs/workflow-1/run-historical",
          runId: 1031,
          startedAt: 1031,
          executionState: "completed" as never,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });

    render(<OutputSection />);

    expect(
      screen.getByTestId("terminal-execution-run-label")
    ).toHaveTextContent("Live Run 1042");
  });

  it("does not add an execution label while the executing run is viewed", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-live" as never,
      },
      executionRunRef: "run-live",
      runSummaries: [
        {
          workflowKey: "workflow-1" as never,
          runRef: "run-live" as never,
          runDirectory: "/runs/workflow-1/run-live",
          runId: 1042,
          startedAt: 1042,
          executionState: "running" as never,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });

    render(<OutputSection />);

    expect(
      screen.queryByTestId("terminal-execution-run-label")
    ).not.toBeInTheDocument();
  });

  it("shows the active workflow's live totals while viewing live output", () => {
    useUiStore.setState({
      activeWorkflowId: "workflow-1",
      loadedWorkflows: [
        {
          id: "workflow-1",
          workflowName: "Live workflow",
          filePath: "workflow.prompt.md",
          executionState: "running" as never,
          currentStep: 1,
          totalSteps: 2,
          startedAt: 2000,
          tokenTotals: {
            total: 5_000,
            coverage: "complete" as never,
            reportedAttemptCount: 1,
            attemptCount: 1,
            isFinal: false,
            byHarness: {},
            byLocalDay: {},
          },
        },
      ],
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-live" as never,
      },
      executionRunRef: "run-live" as never,
      runSummaries: [
        {
          workflowKey: "workflow-1" as never,
          runRef: "run-live" as never,
          runDirectory: "/runs/workflow-1/run-live",
          runId: 7,
          startedAt: 2000,
          executionState: "running" as never,
          definitionRevision: 1,
          stepCount: 2,
          hasMixedHarnesses: false,
          hasMixedModels: false,
          // Stale snapshot totals — the live banner should prefer the
          // workflow's own live-updating totals over this manifest snapshot.
          tokenTotals: {
            total: 999,
            coverage: "complete" as never,
            reportedAttemptCount: 1,
            attemptCount: 1,
            isFinal: false,
            byHarness: {},
            byLocalDay: {},
          },
        },
      ],
    });

    render(<OutputSection />);

    const banner = screen.getByTestId("run-banner");
    expect(banner).toHaveAttribute("data-run-id", "7");
    expect(banner).toHaveTextContent("5000");
  });

  it("keeps the current run banner after the terminal workflow leaves the live list", () => {
    useWorkflowStore.setState({ executionState: "completed" as never });
    useUiStore.setState({
      activeWorkflowId: "workflow-1",
      loadedWorkflows: [],
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-completed" as never,
      },
      executionRunRef: "run-completed" as never,
      runSummaries: [
        {
          workflowKey: "workflow-1" as never,
          runRef: "run-completed" as never,
          runDirectory: "/runs/workflow-1/run-completed",
          runId: 8,
          startedAt: 3000,
          executionState: "running" as never,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });

    render(<OutputSection />);

    expect(screen.getByTestId("run-banner")).toHaveAttribute(
      "data-run-id",
      "8"
    );
    expect(screen.getByTestId("run-banner")).toHaveAttribute(
      "data-execution-state",
      "completed"
    );
  });

  it("shows the viewed historical run's totals instead of the executing run's", () => {
    useUiStore.setState({
      activeWorkflowId: "workflow-1",
      loadedWorkflows: [
        {
          id: "workflow-1",
          workflowName: "Live workflow",
          filePath: "workflow.prompt.md",
          executionState: "running" as never,
          currentStep: 1,
          totalSteps: 2,
          tokenTotals: {
            total: 5_000,
            coverage: "complete" as never,
            reportedAttemptCount: 1,
            attemptCount: 1,
            isFinal: false,
            byHarness: {},
            byLocalDay: {},
          },
        },
      ],
      displayedViewAddress: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-historical" as never,
      },
      executionRunRef: "run-live",
      runSummaries: [
        {
          workflowKey: "workflow-1" as never,
          runRef: "run-historical" as never,
          runDirectory: "/runs/workflow-1/run-historical",
          runId: 1031,
          startedAt: 1031,
          executionState: "completed" as never,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
          tokenTotals: {
            total: 410_000,
            coverage: "complete" as never,
            reportedAttemptCount: 1,
            attemptCount: 1,
            isFinal: true,
            byHarness: {},
            byLocalDay: {},
          },
        },
      ],
    });
    useUiStore.getState().setHistoryView();

    render(<OutputSection />);

    const banner = screen.getByTestId("run-banner");
    expect(banner).toHaveAttribute("data-run-id", "1031");
    expect(banner).toHaveTextContent("410000");
  });
  describe("run banner for a run-mode inline frame", () => {
    const CHILD_ADDRESS = {
      workflowKey: "workflow-1" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: {
        workflowKey: "workflow-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-parent" as never,
      },
      inlinePath: ["step-1"],
      levels: [{ attempt: 1 }],
    } as never;
    const childSummary = (executionState: string) =>
      ({
        workflowKey: "child-wf" as never,
        runRef: "run-child" as never,
        runDirectory: "/runs/child",
        runId: 3,
        startedAt: 1000,
        executionState: executionState as never,
        definitionRevision: 1,
        stepCount: 1,
        hasMixedHarnesses: false,
        hasMixedModels: false,
      }) as never;
    // The active workflow is the parent, still running.
    const parentLive = {
      id: "workflow-1",
      workflowName: "Parent",
      filePath: "parent.prompt.md",
      executionState: "running" as never,
      currentStep: 1,
      totalSteps: 2,
      startedAt: 2000,
    };

    function showChild(
      shownRunBoundLive: boolean,
      childState: string,
      summaryState: string
    ) {
      useWorkflowStore.setState({ executionState: childState as never });
      useUiStore.setState({
        activeWorkflowId: "workflow-1",
        loadedWorkflows: [parentLive as never],
        displayedViewAddress: CHILD_ADDRESS,
        shownRunSummary: childSummary(summaryState),
        shownRunBoundLive,
        inlineFrames: [
          {
            depth: 1,
            address: CHILD_ADDRESS,
            committed: true,
            label: "Verify",
            summary: "Inline workflow",
            mode: "run",
          },
        ] as never,
      });
    }

    it("shows the child's own summary once it has finished, not the parent's live state", () => {
      showChild(true, "completed", "completed");
      render(<OutputSection />);

      const banner = screen.getByTestId("run-banner");
      expect(banner).toHaveAttribute("data-run-id", "3");
      expect(banner).toHaveAttribute("data-execution-state", "completed");
    });

    it("shows the pushed final summary of a bound child that settled, not its load-time one", () => {
      // The state the app really reaches: a settled child has no entry in
      // loadedWorkflows (terminal summaries are removed), the view's history
      // metadata is as old as the load (running), and the host has pushed the
      // final summary into shownRunSummary.
      showChild(true, "completed", "completed");
      useUiStore.setState({
        loadedWorkflows: [],
        shownRunSummary: {
          ...(childSummary("completed") as object),
          tokenTotals: { total: 4242 },
          activeExecutionMs: 9000,
        } as never,
      });
      useWorkflowStore.setState({
        historyOutputs: {
          runMetadata: { runId: 3, executionState: "running" },
        } as never,
      });
      render(<OutputSection />);

      const banner = screen.getByTestId("run-banner");
      expect(banner).toHaveAttribute("data-execution-state", "completed");
      expect(banner).toHaveTextContent("4242");
    });

    it("does not borrow the still-running parent's tokens or start for a settled child", () => {
      showChild(true, "completed", "completed");
      useUiStore.setState({
        loadedWorkflows: [
          { ...parentLive, tokenTotals: { total: 777 } } as never,
        ],
      });
      render(<OutputSection />);

      const banner = screen.getByTestId("run-banner");
      expect(banner).toHaveAttribute("data-execution-state", "completed");
      expect(banner).not.toHaveTextContent("777");
    });

    it("shows the child's own summary for a stored attempt this window does not run", () => {
      showChild(false, "completed", "stopped");
      render(<OutputSection />);

      expect(screen.getByTestId("run-banner")).toHaveAttribute(
        "data-execution-state",
        "stopped"
      );
    });

    it("follows the live summary only while the bound child is running", () => {
      showChild(true, "running", "running");
      render(<OutputSection />);

      expect(screen.getByTestId("run-banner")).toHaveAttribute(
        "data-run-id",
        "3"
      );
      expect(screen.getByTestId("run-banner")).toHaveAttribute(
        "data-execution-state",
        "running"
      );
    });
  });
});
