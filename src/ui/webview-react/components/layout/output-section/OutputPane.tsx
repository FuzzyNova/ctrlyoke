import React, { memo, Profiler, useLayoutEffect, useMemo, useRef } from "react";
import {
  OUTPUT_TABS,
  SELECT_ALL_SCOPE_ATTRIBUTE,
  SELECT_ALL_SCOPES,
  type OutputTab,
} from "@root/types/DashboardConstants";
import type { VirtualItem } from "@tanstack/react-virtual";
import {
  OutputRow,
  RunSummaryBanner,
  WorkspaceWorktreeOwnershipBanner,
} from "@components/output";
import {
  DEFAULT_BASH_OUTPUT_EXPANSION_STATE,
  type BashOutputExpansionSection,
  type BashOutputExpansionState,
} from "@components/output/BashOutput";
import type {
  OutputRowFileUndoRequest,
  SubagentHiddenChangeHandler,
} from "@components/output/OutputRow";
import type { RunBannerData } from "@components/output/RunSummaryBanner";
import type { WorkspaceWorktreeOwnership } from "@root/types/CtrlYokeTypes";
import {
  OutputMinimap,
  type MinimapStep,
} from "@components/output/OutputMinimap";
import type { MinimapBookmark } from "@components/output/OutputMinimapBookmarkFlags";
import type {
  CliHeaderRow,
  OutputRenderRow,
  ParallelGroupHeaderRow,
  StructuredEventRow,
} from "@utils/outputRows";
import type { OutputFindMatch, RowFindDecoration } from "@utils/outputFind";
import { hasHiddenRowActivity } from "@utils/outputAttemptKeys";
import {
  computeResponsePositions,
  type ResponsePosition,
} from "@utils/outputAccessibility";
import type { ToolCallExpansionSection } from "@utils/toolCallLayout";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import {
  OutputScrollSeekPlaceholder,
  SCROLL_SEEK_PLACEHOLDER_REASONS,
  shouldRenderScrollSeekPlaceholder,
} from "./OutputScrollSeekPlaceholder";
import { hasUnloadedRunViewBody } from "@utils/runViewBodyRows";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { OUTPUT_STICKY_TOP_CSS_VAR } from "@components/output/outputStyles";
import { OUTPUT_STICKY_ROW_KEY_ATTRIBUTE } from "@utils/outputDom";
import { Icon } from "../../shared/Icon";
import { useOutputViewportSteps } from "@hooks/useOutputViewportSteps";

/**
 * Cuts the sticky header's prompt/command block down to its first line: the
 * block's top margin (it sits right under the header, see
 * `OUTPUT_STEP_LEAD_BLOCK_BASE`) and padding plus one line box. With the
 * header itself always one line, the pinned block is two lines at most. The
 * edge is a hard cut; the sticky's drop shadow marks it instead of a fade,
 * which would dim the prompt itself. The block is not pulled up any closer to
 * the header: it stays exactly where the real prompt sits, so when the copy
 * steps aside for the real header nothing moves.
 */
const STICKY_PREVIEW_CLIP_STYLE: React.CSSProperties = {
  maxHeight: "calc(var(--cy-output-step-lead-gap) + var(--spacing-sm) + 1lh)",
  overflow: "hidden",
};

/**
 * The text of `fragment` with the line breaks it is displayed with, which
 * `textContent` leaves out between rows. Only an element in the document has
 * them, so it is laid out off screen for a moment.
 */
function renderedText(fragment: DocumentFragment): string {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:-9999px;top:0";
  // Virtualized rows are absolutely positioned; in flow they keep their order.
  fragment
    .querySelectorAll<HTMLElement>("[data-row-key]")
    .forEach((row) => (row.style.position = "static"));
  host.append(fragment);
  document.body.append(host);
  // jsdom has no innerText.
  const text = host.innerText ?? host.textContent ?? "";
  host.remove();
  return text;
}

interface OutputPaneProps {
  activeOutputTab: OutputTab;
  bashExpansionState: ReadonlyMap<string, BashOutputExpansionState>;
  contentHeight: number;
  hasOutput: boolean;
  isExecutionActive: boolean;
  isNavigationTargetVirtualized: boolean;
  isOutputCollapsed: boolean;
  isOutputScrollSeeking: boolean;
  isOutputVirtualized: boolean;
  findBar?: React.ReactNode;
  findDecorations?: Map<string, RowFindDecoration>;
  findQuery?: string;
  findCaseSensitive?: boolean;
  atomicContextReferences: boolean;
  minimapSteps: MinimapStep[];
  minimapBookmarks?: readonly MinimapBookmark[];
  onMinimapBookmarkClick?: (bookmarkId: string) => void;
  nonVirtualRows: OutputRenderRow[];
  nonVirtualSpacerHeight: number;
  outputRef: React.RefCallback<HTMLDivElement>;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  renderedScrollSeekIndices: ReadonlySet<number>;
  /** Rows a text selection spans: never swapped for a seek placeholder. */
  selectionHeldRange?: { startIndex: number; endIndex: number } | null;
  rows: OutputRenderRow[];
  /** Resolved bookmarks keyed by row, so each row receives only its own value. */
  bookmarksByRowKey?: ReadonlyMap<string, OutputBookmark>;
  showVirtualizationOverlay: boolean;
  virtualRows: VirtualItem[];
  virtualizedTotalSize: number;
  measureRowElement: React.RefCallback<HTMLDivElement>;
  measureStaticRowElement: React.RefCallback<HTMLDivElement>;
  /** Run identity/status/totals for whichever run is displayed; absent when there's no run to show (e.g. a fresh draft). */
  runBanner?: RunBannerData;
  workspaceWorktreeOwnership?: WorkspaceWorktreeOwnership;
  isRunBannerPinned: boolean;
  onToggleRunBannerPinned: () => void;
  /** Whether the header of the step being read sticks below the run banner. */
  isStepHeaderPinned: boolean;
  /** Row offsets from the shared row layout, indexed like `rows`. */
  rowStarts: readonly number[];
  /** True while browsing history and a different run is executing live. */
  showBackToLive: boolean;
  onBackToLive: () => void;
  onBashExpansionChange: (
    rowKey: string,
    section: BashOutputExpansionSection,
    expanded: boolean
  ) => void;
  onScriptVerdictExpansionChange: (rowKey: string, expanded: boolean) => void;
  onScriptOutputExpansionChange: (
    rowKey: string,
    toggleKey: string,
    expanded: boolean
  ) => void;
  /** Show/Hide on a filtered-run stub (its row key). */
  onFilteredRunToggle?: (rowKey: string) => void;
  /** The subagents hidden in this view, for strips and spawn cards. */
  hiddenSubagentKeys?: ReadonlySet<string>;
  /** Hide/Show on a subagent strip, stub or spawn card. */
  onSubagentHiddenChange?: SubagentHiddenChangeHandler;
  /** Hide/Show on a sub-workflow attempt's latest-output label. */
  onChildOutputToggle?: (childKey: string) => void;
  /** `target` is the element clicked, which names the row for Details. */
  onContextMenuOpen: (
    x: number,
    y: number,
    scrollContainer: HTMLDivElement,
    target: EventTarget | null
  ) => void;
  onDiffCollapsedChange: (
    rowKey: string,
    diffKey: string,
    collapsed: boolean
  ) => void;
  onDiffGapExpand: (
    rowKey: string,
    diffKey: string,
    gapIndex: number,
    nextExpandedToLine: number
  ) => void;
  onFileUndo: (
    row: StructuredEventRow,
    request: OutputRowFileUndoRequest
  ) => void;
  onMinimapStepClick: (step: MinimapStep) => void;
  /** Target keys of hidden steps that have produced output since being hidden. */
  hiddenActivityKeys: ReadonlySet<string>;
  onMinimapStepToggle: (step: MinimapStep) => void;
  onMinimapStepSolo: (step: MinimapStep) => void;
  onOutputProfilerRender: React.ProfilerOnRenderCallback;
  onPromptView: (row: CliHeaderRow | ParallelGroupHeaderRow) => void;
  onScroll: React.UIEventHandler<HTMLDivElement>;
  onTouchCancel: React.TouchEventHandler<HTMLDivElement>;
  onTouchEnd: React.TouchEventHandler<HTMLDivElement>;
  onTouchMove: React.TouchEventHandler<HTMLDivElement>;
  onTouchStart: React.TouchEventHandler<HTMLDivElement>;
  onToolCallExpansionChange: (
    rowKey: string,
    section: ToolCallExpansionSection,
    expanded: boolean
  ) => void;
  onWheel: React.WheelEventHandler<HTMLDivElement>;
  /**
   * Fires in the capture phase for any pointer, wheel, touch or key input in
   * the pane, before its own handlers read geometry.
   */
  onUserInputCapture: () => void;
  activeMatch?: OutputFindMatch | null;
}

function renderOutputRow(
  row: OutputRenderRow,
  props: Pick<
    OutputPaneProps,
    | "bashExpansionState"
    | "findDecorations"
    | "findQuery"
    | "findCaseSensitive"
    | "atomicContextReferences"
    | "isExecutionActive"
    | "onBashExpansionChange"
    | "onScriptVerdictExpansionChange"
    | "onScriptOutputExpansionChange"
    | "onFilteredRunToggle"
    | "hiddenSubagentKeys"
    | "onSubagentHiddenChange"
    | "onChildOutputToggle"
    | "onDiffCollapsedChange"
    | "onDiffGapExpand"
    | "onFileUndo"
    | "onPromptView"
    | "onToolCallExpansionChange"
    | "activeMatch"
    | "hiddenActivityKeys"
    | "bookmarksByRowKey"
  >,
  isStickyCopy = false,
  responsePosition?: ResponsePosition
): React.ReactNode {
  return (
    <OutputRow
      row={row}
      bookmark={
        isStickyCopy ? undefined : props.bookmarksByRowKey?.get(row.key)
      }
      responseNumber={responsePosition?.position}
      responseCount={responsePosition?.count}
      isStickyCopy={isStickyCopy}
      findDecorations={props.findDecorations?.get(row.key)}
      findQuery={props.findQuery}
      findCaseSensitive={props.findCaseSensitive}
      atomicContextReferences={props.atomicContextReferences}
      activeFindMatch={
        props.activeMatch?.rowKey === row.key ? props.activeMatch : null
      }
      isExecutionActive={props.isExecutionActive}
      onPromptView={props.onPromptView}
      onFileUndo={props.onFileUndo}
      onDiffCollapsedChange={props.onDiffCollapsedChange}
      onDiffGapExpand={props.onDiffGapExpand}
      onToolCallExpansionChange={props.onToolCallExpansionChange}
      bashExpansion={
        props.bashExpansionState.get(row.key) ??
        DEFAULT_BASH_OUTPUT_EXPANSION_STATE
      }
      onBashExpansionChange={props.onBashExpansionChange}
      onScriptVerdictExpansionChange={props.onScriptVerdictExpansionChange}
      onScriptOutputExpansionChange={props.onScriptOutputExpansionChange}
      onFilteredRunToggle={props.onFilteredRunToggle}
      hiddenSubagentKeys={props.hiddenSubagentKeys}
      onSubagentHiddenChange={props.onSubagentHiddenChange}
      onToggleChildOutput={props.onChildOutputToggle}
      hasHiddenActivity={hasHiddenRowActivity(row, props.hiddenActivityKeys)}
    />
  );
}

const OutputPaneComponent: React.FC<OutputPaneProps> = (props) => {
  const {
    activeOutputTab,
    contentHeight,
    hasOutput,
    isNavigationTargetVirtualized,
    isOutputCollapsed,
    isOutputScrollSeeking,
    isOutputVirtualized,
    findBar,
    minimapSteps,
    minimapBookmarks,
    onMinimapBookmarkClick,
    nonVirtualRows,
    nonVirtualSpacerHeight,
    outputRef,
    scrollContainerRef,
    renderedScrollSeekIndices,
    selectionHeldRange,
    rows,
    showVirtualizationOverlay,
    virtualRows,
    virtualizedTotalSize,
    measureRowElement,
    measureStaticRowElement,
    runBanner,
    workspaceWorktreeOwnership,
    isRunBannerPinned,
    onToggleRunBannerPinned,
    isStepHeaderPinned,
    rowStarts,
    showBackToLive,
    onBackToLive,
    onContextMenuOpen,
    onMinimapStepClick,
    onMinimapStepToggle,
    onMinimapStepSolo,
    onOutputProfilerRender,
    onScroll,
    onTouchCancel,
    onTouchEnd,
    onTouchMove,
    onTouchStart,
    onUserInputCapture,
    onWheel,
  } = props;

  // Distinct article names for a step's several assistant messages.
  const responsePositions = useMemo(
    () => computeResponsePositions(rows),
    [rows]
  );

  // Sticky section toggles must stop below a pinned banner, whose height
  // changes with its content (worktree buttons, wrapping on narrow panes).
  const runBannerRef = useRef<HTMLDivElement>(null);
  const hasRunBanner = runBanner !== undefined;
  useLayoutEffect(() => {
    const scrollElement = scrollContainerRef.current;
    const banner = runBannerRef.current;
    if (!scrollElement) return;
    if (!isRunBannerPinned || !hasRunBanner || !banner) {
      scrollElement.style.removeProperty(OUTPUT_STICKY_TOP_CSS_VAR);
      return;
    }
    const applyOffset = () =>
      scrollElement.style.setProperty(
        OUTPUT_STICKY_TOP_CSS_VAR,
        `${banner.offsetHeight}px`
      );
    applyOffset();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(applyOffset);
    observer.observe(banner);
    return () => observer.disconnect();
  }, [hasRunBanner, isRunBannerPinned, scrollContainerRef]);

  // A row of a paged run view whose body has not arrived renders the
  // placeholder at its estimate, seeking or not, and is never measured: its
  // estimate stands until the real row mounts.
  const runViewPages = useRunViewPagesStore((state) => state.pages);

  const { stickySlotRef, stickyContentRef, stickyRows } =
    useOutputViewportSteps({
      isActive:
        hasOutput &&
        !isOutputCollapsed &&
        activeOutputTab === OUTPUT_TABS.OUTPUT,
      isStickyEnabled: isStepHeaderPinned,
      rows,
      rowStarts,
      totalSize: contentHeight,
      scrollContainerRef,
    });

  const handleCopyCapture = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const chips = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        "[data-atomic-reference-copy-text]"
      )
    );
    const selectedChips = chips.filter((chip) => {
      try {
        return range.intersectsNode(chip);
      } catch {
        return false;
      }
    });
    if (selectedChips.length === 0) return;

    const fragment = range.cloneContents();
    fragment
      .querySelectorAll<HTMLElement>("[data-atomic-reference-copy-text]")
      .forEach((chip) => {
        chip.replaceWith(
          document.createTextNode(
            chip.getAttribute("data-atomic-reference-copy-text") ??
              chip.textContent ??
              ""
          )
        );
      });
    event.clipboardData.setData("text/plain", renderedText(fragment));
    event.preventDefault();
  };

  return (
    <div
      onPointerDownCapture={onUserInputCapture}
      onWheelCapture={onUserInputCapture}
      onTouchStartCapture={onUserInputCapture}
      onKeyDownCapture={onUserInputCapture}
      aria-hidden={activeOutputTab !== OUTPUT_TABS.OUTPUT || isOutputCollapsed}
      className={`absolute inset-0 flex flex-row min-h-0 ${
        isOutputCollapsed
          ? "hidden"
          : activeOutputTab === OUTPUT_TABS.OUTPUT
            ? ""
            : "invisible pointer-events-none"
      }`}
    >
      {findBar}
      {/* Focusable so a press on output text takes focus. VS Code's webview
          host runs Ctrl/Cmd+C as execCommand("copy") and, when focus is on
          <body>, first refocuses the last focused element (a prompt editor or
          button), which moves the selection away and copies nothing. It is a
          named region so screen readers can jump to it; its handlers only
          track scrolling, touch and copy. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={outputRef}
        id="output-content"
        role="region"
        aria-label="Workflow output"
        tabIndex={-1}
        {...{ [SELECT_ALL_SCOPE_ATTRIBUTE]: SELECT_ALL_SCOPES.CONTENTS }}
        className="cy-output-scaled font-mono text-(length:--cy-output-font-size-sm) min-h-0 p-0 flex-1 overflow-y-auto scrollbar-hide outline-none"
        style={{ overflowAnchor: "none" }}
        onScroll={onScroll}
        onWheel={onWheel}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchCancel}
        onCopyCapture={handleCopyCapture}
        onContextMenu={(e) => {
          e.preventDefault();
          onContextMenuOpen(e.clientX, e.clientY, e.currentTarget, e.target);
        }}
      >
        {workspaceWorktreeOwnership && (
          <WorkspaceWorktreeOwnershipBanner
            ownership={workspaceWorktreeOwnership}
          />
        )}
        {runBanner && (
          <RunSummaryBanner
            runId={runBanner.runId}
            startedAt={runBanner.startedAt}
            executionState={runBanner.executionState}
            tokenTotals={runBanner.tokenTotals}
            duration={runBanner.duration}
            worktree={runBanner.worktree}
            address={runBanner.address}
            isPinned={isRunBannerPinned}
            onTogglePinned={onToggleRunBannerPinned}
            containerRef={runBannerRef}
            showBackToLive={showBackToLive}
            onBackToLive={onBackToLive}
          />
        )}
        {!hasOutput ? (
          <p className="text-center text-description-fg italic p-(--spacing-lg)">
            Output will appear here during execution
          </p>
        ) : (
          <>
            {/* Zero-height slot that sticks just below a pinned run banner. Its
              on-screen top is the top of the readable area, which is what
              useOutputViewportSteps measures against; the stuck header hangs
              below it without taking any space in the row flow. */}
            <div
              ref={stickySlotRef}
              data-output-sticky-slot
              className="sticky z-raised h-0"
              style={{ top: `var(${OUTPUT_STICKY_TOP_CSS_VAR}, 0px)` }}
            >
              {stickyRows && (
                <div
                  ref={stickyContentRef}
                  data-output-sticky-copy
                  data-testid="output-sticky-step"
                  className="absolute inset-x-0 top-0 bg-(--bg-primary) border-b-2 border-(--border-color) shadow-(--cy-output-sticky-step-shadow)"
                >
                  {/* The same rows the stream renders, so the copy lines up
                    exactly with the real header when it scrolls back in. */}
                  <div
                    {...{
                      [OUTPUT_STICKY_ROW_KEY_ATTRIBUTE]:
                        stickyRows.headerRow.key,
                    }}
                  >
                    {renderOutputRow(stickyRows.headerRow, props, true)}
                  </div>
                  {stickyRows.previewRow && (
                    <div
                      style={STICKY_PREVIEW_CLIP_STYLE}
                      {...{
                        [OUTPUT_STICKY_ROW_KEY_ATTRIBUTE]:
                          stickyRows.previewRow.key,
                      }}
                    >
                      {renderOutputRow(stickyRows.previewRow, props, true)}
                    </div>
                  )}
                </div>
              )}
            </div>
            {/* The autoscroll glide clips this box while it translates the row
              container, so the translated overflow never reaches scrollHeight. */}
            <div data-output-glide-clip>
              <Profiler
                id={isOutputVirtualized ? "OutputVirtualRows" : "OutputRows"}
                onRender={onOutputProfilerRender}
              >
                {isOutputVirtualized ? (
                  <div
                    data-output-row-container
                    style={{
                      height: `${virtualizedTotalSize}px`,
                      position: "relative",
                      width: "100%",
                    }}
                  >
                    {virtualRows.map((virtualRow) => {
                      const row = rows[virtualRow.index];
                      if (!row) return null;

                      const isBodyUnloaded = hasUnloadedRunViewBody(
                        row,
                        runViewPages
                      );
                      const isSelectionHeld =
                        !!selectionHeldRange &&
                        virtualRow.index >= selectionHeldRange.startIndex &&
                        virtualRow.index <= selectionHeldRange.endIndex;
                      const renderScrollSeekPlaceholder =
                        isBodyUnloaded ||
                        (isOutputScrollSeeking &&
                          !isNavigationTargetVirtualized &&
                          !renderedScrollSeekIndices.has(virtualRow.index) &&
                          !isSelectionHeld &&
                          shouldRenderScrollSeekPlaceholder(row));

                      return (
                        <div
                          key={virtualRow.key}
                          ref={
                            renderScrollSeekPlaceholder
                              ? undefined
                              : measureRowElement
                          }
                          data-index={virtualRow.index}
                          data-row-key={row.key}
                          className="flow-root"
                          // Positioned by `top`, not translateY: sticky offsets are
                          // computed from layout and ignore ancestor transforms, so
                          // a translated row pins an expanded section's sticky
                          // "Hide full output" toggle to the section's bottom.
                          style={{
                            position: "absolute",
                            top: virtualRow.start,
                            width: "100%",
                          }}
                        >
                          {renderScrollSeekPlaceholder ? (
                            <OutputScrollSeekPlaceholder
                              row={row}
                              bookmark={props.bookmarksByRowKey?.get(row.key)}
                              height={virtualRow.size}
                              reason={
                                isBodyUnloaded
                                  ? SCROLL_SEEK_PLACEHOLDER_REASONS.LOADING
                                  : SCROLL_SEEK_PLACEHOLDER_REASONS.RENDERING
                              }
                            />
                          ) : (
                            renderOutputRow(
                              row,
                              props,
                              false,
                              responsePositions.get(row.key)
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div data-output-row-container>
                    {nonVirtualRows.map((row, rowIndex) => {
                      // A step filter can drop a paged run under the
                      // virtualization threshold; its stub rows render the
                      // same way as in the virtualized path.
                      const isBodyUnloaded = hasUnloadedRunViewBody(
                        row,
                        runViewPages
                      );
                      return (
                        <div
                          key={row.key}
                          ref={
                            isBodyUnloaded ? undefined : measureStaticRowElement
                          }
                          data-index={rowIndex}
                          data-row-key={row.key}
                          className="flow-root"
                        >
                          {isBodyUnloaded ? (
                            <OutputScrollSeekPlaceholder
                              row={row}
                              bookmark={props.bookmarksByRowKey?.get(row.key)}
                              height={row.estimateSize}
                              reason={SCROLL_SEEK_PLACEHOLDER_REASONS.LOADING}
                            />
                          ) : (
                            renderOutputRow(
                              row,
                              props,
                              false,
                              responsePositions.get(row.key)
                            )
                          )}
                        </div>
                      );
                    })}
                    {nonVirtualSpacerHeight > 0 && (
                      <div
                        aria-hidden="true"
                        style={{ height: `${nonVirtualSpacerHeight}px` }}
                      />
                    )}
                  </div>
                )}
              </Profiler>
            </div>
          </>
        )}
      </div>

      {showVirtualizationOverlay && (
        <div className="cy-output-scaled pointer-events-none absolute inset-y-0 left-0 right-(--cy-output-minimap-width) flex items-center justify-center">
          <div className="flex items-center gap-2 rounded-sm border border-widget-border bg-editor-bg/90 px-3 py-1.5 text-xs text-description-fg shadow-xs backdrop-blur-[1px]">
            <Icon name="loading" className="codicon-modifier-spin" />
            <span>Rendering output…</span>
          </div>
        </div>
      )}

      {hasOutput && (
        <Profiler id="OutputMinimap" onRender={onOutputProfilerRender}>
          <OutputMinimap
            steps={minimapSteps}
            scrollContainerRef={scrollContainerRef}
            contentHeight={contentHeight}
            onStepClick={onMinimapStepClick}
            onStepToggle={onMinimapStepToggle}
            onStepSolo={onMinimapStepSolo}
            bookmarks={minimapBookmarks}
            onBookmarkClick={onMinimapBookmarkClick}
          />
        </Profiler>
      )}
    </div>
  );
};

export const OutputPane = memo(OutputPaneComponent);
