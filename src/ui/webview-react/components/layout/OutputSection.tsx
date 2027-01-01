import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";
import { useWorkflowStore } from "@store/workflowStore";
import {
  countActiveOutputFilterDimensions,
  getOutputFilterEntry,
  useUiStore,
  type OutputScrollTarget,
} from "@store/uiStore";
import { useOutputEventKindFilter } from "@hooks/useOutputEventKindFilter";
import { useOutputContentFilters } from "@hooks/useOutputContentFilters";
import { isFindShortcut } from "@utils/findShortcut";
import { isExecutionFinished, isWorkflowActive } from "@utils/status";
import { useSettingsStore } from "@store/settingsStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  useElementNarrow,
  useElementResizeActivity,
  useElementTier,
} from "@hooks/useElementNarrow";
import { useOutputExport } from "@hooks/useOutputExport";
import { usePresence } from "@hooks/usePresence";
import { SLIDE_DOWN_PANEL_EXIT_DURATION_MS } from "@utils/panelAnimation";
import { usePanelShortcuts } from "@hooks/usePanelShortcuts";
import { useTouchTap } from "@hooks/useTouchTap";
import { announceLastResponse } from "@hooks/useOutputAnnouncer";
import { useOutputMinimapModel } from "@hooks/useOutputMinimapModel";
import {
  useOutputNavigation,
  type PendingNavigationState,
} from "@hooks/useOutputNavigation";
import { useOutputRowsModel } from "@hooks/useOutputRowsModel";
import { getAttemptKeysWithHiddenActivity } from "@utils/outputAttemptKeys";
import { useOutputScrollSeek } from "@hooks/useOutputScrollSeek";
import { useRunViewPageFetcher } from "@hooks/useRunViewPageFetcher";
import { useRunViewPageEviction } from "@hooks/useRunViewPageEviction";
import { useOutputScrollTarget } from "@hooks/useOutputScrollTarget";
import { useOutputAutoscrollGlide } from "@hooks/useOutputAutoscrollGlide";
import { useOutputRowEntrance } from "@hooks/useOutputRowEntrance";
import { useOutputUndoActions } from "@hooks/useOutputUndoActions";
import { useOutputTextSelection } from "@hooks/useOutputTextSelection";
import { useOutputVirtualization } from "@hooks/useOutputVirtualization";
import { useOutputViewIdentity } from "@hooks/useOutputViewIdentity";
import { useOutputFind } from "@hooks/useOutputFind";
import { useFontSizeControls } from "@hooks/useFontSizeControls";
import {
  bucketOutputContentWidth,
  DIFF_SPLIT_VIEW_THRESHOLD,
  OUTPUT_CONTENT_WIDTH_BUCKET,
  OUTPUT_SECTION_HEADER_MINIMAL_THRESHOLD,
  OUTPUT_SECTION_HEADER_VERY_NARROW_THRESHOLD,
  OUTPUT_SECTION_HEADER_NARROW_THRESHOLD,
} from "@utils/outputLineMetrics";
import {
  MESSAGE_TYPES,
  EXECUTION_STATES,
  SESSION_KINDS,
} from "../../types/messages";
import {
  DIFF_VIEW_TYPES,
  IN_FLIGHT_EXECUTION_STATES,
  OUTPUT_SCROLL_APPLY_PHASES,
  OUTPUT_TABS,
  PANEL_SHORTCUT_TARGETS,
  type DiffViewType,
} from "@root/types/DashboardConstants";
import { type MinimapStep } from "../output/OutputMinimap";
import { OutputFindBar } from "../output";
import { FIND_BAR_DRAWER_PLACEMENTS } from "../output/OutputFindBar";
import { OutputFilterDrawer } from "../output/OutputFilterDrawer";
import { useOutputFilterFacets } from "@hooks/useOutputFilterFacets";
import { subagentAncestorKeys } from "@utils/outputFilterFacets";
import {
  isManagedWorktreeUndoUnavailable,
  type RunBannerData,
} from "../output/RunSummaryBanner";
import { TerminalView } from "../output/TerminalView";
import { IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE } from "@root/utils/InFlightRunUndo";
import {
  isSameOutputAttempt,
  pickOutputAttempt,
} from "@root/utils/OutputAttemptIdentity";
import { liveRunDuration, settledRunDuration } from "../workflow/RunDuration";
import { isTerminalSessionInUseByActiveStep } from "@utils/terminalPresentation";
import { useTerminalStore } from "@store/terminalStore";
import type { TerminalSession } from "@store/terminalStore";
import { terminalRegistry } from "../../terminalRegistry";
import { ExportOutputModal } from "./output-section/ExportOutputModal";
import { OutputSectionHeader } from "./output-section/OutputSectionHeader";
import { FocusModeButton } from "./output-section/FocusModeButton";
import { OutputPane } from "./output-section/OutputPane";
import { OutputUndoDialogs } from "./output-section/OutputUndoDialogs";
import { ChildRunChangesDialog } from "@components/output/ChildRunChangesDialog";

import { triggerPanelAnimation } from "@utils/panelAnimation";
import { withPanelShortcutHint } from "@utils/platform";
import { useOutputContextMenu } from "@hooks/useOutputContextMenu";
import { useResolvedOutputBookmarks } from "@hooks/useOutputBookmarks";
import { useRevealThenScroll } from "@hooks/useRevealThenScroll";
import {
  getOutputPinnedTopPx,
  locateOutputBookmarks,
} from "@utils/outputBookmarkPlacement";
import { RenameOutputBookmarkDialog } from "@components/output/RenameOutputBookmarkDialog";
import { useLongPress } from "@hooks/useLongPress";
import { useDelayedFlag } from "@hooks/useDelayedFlag";
import { getTargetKey, toOutputMessageTarget } from "@utils/outputProjection";
import { findOutputReveal } from "@utils/revealOutputAttempt";
import {
  findCollapsedRunHoldingMatch,
  findCollapsedRunHoldingRow,
  findOutputMatches,
} from "@utils/outputFind";
import {
  getProfilerState,
  logProfilerEvent,
  shouldLogScrollAttribution,
  shouldLogScrollFrame,
} from "@utils/performanceProfiler";
import { WebviewLog } from "@utils/logger";
import { firstHiddenRowKeyOf, getAttemptRowKeyBase } from "@utils/outputRows";
import {
  captureViewportRowAnchor,
  findRenderedRowElementByKey,
} from "@utils/outputDom";
import {
  LARGE_WORKFLOW_ROW_THRESHOLD,
  OUTPUT_AUTOSCROLL_REARM_THRESHOLD_PX,
  OUTPUT_USER_SCROLL_INPUT_GRACE_MS,
} from "@utils/outputScrollConstants";
import {
  OUTPUT_SCROLL_VERDICTS,
  classifyOutputScrollEvent,
  getDistanceFromBottomPx,
  nextAutoscrollArmed,
  resolveDiffGapExpansionScrollTarget,
  resolveTogglePinScrollTarget,
} from "@utils/outputAutoscroll";
import {
  OutputTogglePinContext,
  collapsibleOutputSectionSelector,
  getEnclosingCollapsibleOutputSection,
} from "@components/output/CollapsibleOutputSection";
import {
  OUTPUT_ROW_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import {
  isRunShown,
  topInlineFrameMode,
  workflowViewAddressKey,
} from "@utils/viewAddress";
import { Icon } from "../shared/Icon";

// Stable empty fallback — avoids infinite re-render from `?? []` returning a new
// array reference on every useSyncExternalStore snapshot call.
const EMPTY_TERMINAL_SESSIONS: TerminalSession[] = [];
const EMPTY_HIDDEN_TARGET_KEYS: readonly string[] = [];
const EMPTY_HIDDEN_ATTEMPT_KEYS: readonly string[] = [];
const EMPTY_HIDDEN_AT_MS: Readonly<Record<string, number>> = {};

// Stable workflowId used for standalone user shell sessions (no active workflow).
const SHELL_WORKFLOW_ID = "_shell";

/**
 * How long output must stay unrendered before the "Rendering output…" overlay
 * appears. Staging and virtual-range setup usually finish within a few frames;
 * an overlay that appears for that long reads as a glitch, not as progress.
 */
const RENDERING_OVERLAY_SHOW_DELAY_MS = 500;

const OUTPUT_SCROLL_TARGET_COMMIT_MAX_RETRIES = 5; // animation-frame retries for capturing a viewport anchor when rows are mid-transition (e.g. scroll-seek placeholder swap).
const MAX_NAV_ALIGNMENT_ATTEMPTS = 8; // max correction passes when aligning minimap/step navigation.
const MAX_NAVIGATION_STABILIZATION_MS = 1000; // time limit for navigation alignment before accepting the current position.
const DEFAULT_OUTPUT_SCROLL_TARGET: OutputScrollTarget = { kind: "bottom" };

/**
 * OutputSection Component
 *
 * Renders all CLI outputs and status messages in chronological order.
 * Features:
 * - Collapsible section header
 * - Auto-scroll toggle
 * - Export to markdown
 * - Empty state display
 * - Streaming indicator support
 * - Output minimap rail for navigation and prompt-level undo
 *
 * Performance notes:
 * - Uses granular Zustand selectors so streaming chunk updates only cause
 *   the streaming CliOutput row to re-render, not the entire list.
 * - CliOutput rows for completed steps are wrapped with React.memo so they
 *   skip reconciliation when their props haven't changed.
 */
const OutputSectionInner: React.FC = () => {
  // ── Granular store selectors ───────────────────────────────────────────────
  // Each selector is independent so only the relevant slice of state triggers
  // a re-render of this component.
  const fileName = useWorkflowStore((s) => s.fileName);
  const executionState = useWorkflowStore((s) => s.executionState);
  const stopReason = useWorkflowStore((s) => s.stopReason);
  const pauseReason = useWorkflowStore((s) => s.pauseReason);
  const currentStep = useWorkflowStore((s) => s.currentStep);
  const activeStepIndices = useWorkflowStore((s) => s.activeStepIndices);
  const totalSteps = useWorkflowStore((s) => s.totalSteps);
  const steps = useWorkflowStore((s) => s.steps);
  const parallelGroups = useWorkflowStore((s) => s.parallelGroups);
  const finalStep = useWorkflowStore((s) => s.finalStep);
  const cliOutputs = useWorkflowStore((s) => s.liveOrderedEntries);
  const liveOrderedEntries = cliOutputs; // alias for clarity
  const liveActivityEntries = useWorkflowStore((s) => s.liveActivityEntries);
  // streamingChunks changes on every token — keep it isolated so the
  // auto-scroll effect doesn't require rebuilding allMessages.
  const streamingChunks = useWorkflowStore((s) => s.streamingChunks);
  const finalStepStreamingChunks = useWorkflowStore(
    (s) => s.finalStepStreamingChunks
  );
  const historyOutputs = useWorkflowStore((s) => s.historyOutputs);
  const importedSequenceBoundary = useWorkflowStore(
    (s) => s.importedSequenceBoundary
  );
  const workspaceSnapshots = useWorkflowStore((s) => s.workspaceSnapshots);
  const finalStepWorkspaceSnapshots = useWorkflowStore(
    (s) => s.finalStepWorkspaceSnapshots
  );
  const undoRecords = useWorkflowStore((s) => s.undoRecords);

  const outputCollapsed = useUiStore((s) => s.outputCollapsed);
  const outputFilterVersion = useUiStore((s) => s.outputFilterVersion);
  const outputFilters = useUiStore((s) => s.outputFilters);
  const toggleHiddenOutputTarget = useUiStore(
    (s) => s.toggleHiddenOutputTarget
  );
  const soloOutputTargets = useUiStore((s) => s.soloOutputTargets);
  const editorCollapsed = useUiStore((s) => s.editorCollapsed);
  const toggleOutputCollapse = useUiStore((s) => s.toggleOutputCollapse);
  const isViewingHistory = useUiStore((s) => s.isViewingHistory);
  // Stable identity of the run being displayed. Row measurements are cached by
  // row key, and the same key can have a very different height in another run,
  // so anything keyed on "which run am I looking at" must key on the address —
  // never on a list position, which shifts when runs are deleted.
  // A run-mode inline frame shows a child run: its address key is its identity.
  const displayedRunRef = useUiStore((s) => {
    const address = s.displayedViewAddress;
    if (address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) return address.runRef;
    return isRunShown(address, topInlineFrameMode(s))
      ? workflowViewAddressKey(address!)
      : null;
  });
  // Terminal sessions remain owned by the executing run when the client
  // navigates to a historical run (or the lineage draft). Resolve that run's
  // manifest-backed ID so the terminal context can state the split explicitly
  // without implying that navigation rebound the PTY.
  const terminalExecutionRunLabel = useUiStore((s) => {
    const displayedAddress = s.displayedViewAddress;
    const executionRunRef = s.executionRunRef;
    if (
      !displayedAddress ||
      !executionRunRef ||
      (displayedAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        displayedAddress.runRef === executionRunRef)
    ) {
      return null;
    }

    const executionRunId = s.runSummaries.find(
      (summary) => summary.runRef === executionRunRef
    )?.runId;
    return executionRunId === undefined ? null : `Live Run ${executionRunId}`;
  });
  // The run summary banner always tracks whatever run is actually being
  // viewed. The executing run uses its live-updating totals while its summary
  // is still in loadedWorkflows; terminal runs fall back to their persisted
  // summary because completion intentionally removes them from that live-only
  // list. Selectors return store
  // references (not freshly built objects) so they stay referentially
  // stable — and the component doesn't re-render — while unrelated store
  // fields change; only the useMemo below allocates the combined object,
  // and only when one of its inputs actually changes.
  // A run-mode inline frame shows a child run: its own summary (sent by the
  // host with the run view) stands in for the lineage's list entry.
  const displayedRunSummary = useUiStore((s) => {
    const displayedAddress = s.displayedViewAddress;
    if (displayedAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      return s.runSummaries.find(
        (summary) => summary.runRef === displayedAddress.runRef
      );
    }
    return isRunShown(displayedAddress, topInlineFrameMode(s))
      ? (s.shownRunSummary ?? undefined)
      : undefined;
  });
  const displayedAddress = useUiStore((s) => s.displayedViewAddress);
  const outputFilterAddressKey = displayedAddress
    ? workflowViewAddressKey(displayedAddress)
    : SHELL_WORKFLOW_ID;
  const hiddenOutputEntry = outputFilters[outputFilterAddressKey];
  const liveWorkflowSummary = useUiStore((s) =>
    s.loadedWorkflows.find((w) => w.id === s.activeWorkflowId)
  );
  const executionRunRef = useUiStore((s) => s.executionRunRef);
  const shownRunBoundLive = useUiStore((s) => s.shownRunBoundLive);
  const historyRunMetadata = useWorkflowStore(
    (s) => s.historyOutputs?.runMetadata
  );
  const runBannerPinned = useUiStore((s) => s.runBannerPinned);
  const stepHeaderPinned = useUiStore((s) => s.stepHeaderPinned);
  const workspaceWorktreeOwnership = useUiStore(
    (s) => s.workspaceWorktreeOwnership
  );
  const toggleRunBannerPinned = useUiStore((s) => s.toggleRunBannerPinned);
  const displayedRunBanner = useMemo<RunBannerData | undefined>(() => {
    if (!displayedRunSummary || !displayedAddress) return undefined;
    // The banner's merge action names a top-level run; a child run has none.
    const bannerAddress =
      displayedAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
        ? displayedAddress
        : undefined;
    // A child run is live only while this client is bound to its running
    // instance (the snapshot carried live state and it has not settled). A
    // finished child, or an older attempt, shows its own summary: the active
    // workflow's live summary may still be the parent's.
    const isDisplayedExecutionRun = bannerAddress
      ? executionRunRef === bannerAddress.runRef
      : shownRunBoundLive &&
        liveWorkflowSummary !== undefined &&
        isWorkflowActive(executionState);
    if (!isDisplayedExecutionRun) {
      const matchingHistoryMetadata =
        historyRunMetadata?.runId === displayedRunSummary.runId
          ? historyRunMetadata
          : undefined;
      return {
        runId: displayedRunSummary.runId,
        address: bannerAddress,
        startedAt:
          matchingHistoryMetadata?.startedAt ?? displayedRunSummary.startedAt,
        // The history metadata is as old as the view load. A child that settled
        // since then has its final summary pushed (SHOWN_RUN_SUMMARY_UPDATED),
        // which must not lose to the load-time state.
        executionState:
          matchingHistoryMetadata &&
          !(
            isExecutionFinished(displayedRunSummary.executionState) &&
            !isExecutionFinished(matchingHistoryMetadata.executionState)
          )
            ? matchingHistoryMetadata.executionState
            : displayedRunSummary.executionState,
        stopReason:
          matchingHistoryMetadata?.stopReason ?? displayedRunSummary.stopReason,
        pauseReason,
        endReason: displayedRunSummary.endReason,
        tokenTotals: displayedRunSummary.tokenTotals,
        duration: settledRunDuration(displayedRunSummary.activeExecutionMs),
        worktree:
          displayedRunSummary.worktree ?? matchingHistoryMetadata?.worktree,
        importedFrom:
          matchingHistoryMetadata?.importedFrom ??
          displayedRunSummary.importedFrom,
      };
    }
    return {
      runId: displayedRunSummary.runId,
      address: bannerAddress,
      startedAt:
        liveWorkflowSummary?.startedAt ?? displayedRunSummary.startedAt,
      executionState: liveWorkflowSummary?.executionState ?? executionState,
      stopReason: stopReason ?? displayedRunSummary.stopReason,
      pauseReason,
      // The summary is as old as the view load; it describes this run's end
      // only while it agrees with the live state, never a state it has left.
      endReason:
        displayedRunSummary.executionState ===
        (liveWorkflowSummary?.executionState ?? executionState)
          ? displayedRunSummary.endReason
          : undefined,
      tokenTotals:
        liveWorkflowSummary?.tokenTotals ?? displayedRunSummary.tokenTotals,
      duration: liveWorkflowSummary
        ? liveRunDuration(liveWorkflowSummary)
        : settledRunDuration(displayedRunSummary.activeExecutionMs),
      // Keep this run-owned: the bound live instance may not be the run shown
      // in the banner while history navigation is in progress.
      worktree: displayedRunSummary.worktree,
      importedFrom: displayedRunSummary.importedFrom,
    };
  }, [
    displayedRunSummary,
    executionRunRef,
    executionState,
    stopReason,
    pauseReason,
    historyRunMetadata,
    liveWorkflowSummary,
    shownRunBoundLive,
    displayedAddress,
  ]);
  const diffsCollapsed = useUiStore((s) => s.diffsCollapsed);
  const diffResetVersion = useUiStore((s) => s.diffResetVersion);
  const expandAllDiffs = useUiStore((s) => s.expandAllDiffs);
  const collapseAllDiffs = useUiStore((s) => s.collapseAllDiffs);
  const {
    outputFontSize,
    terminalFontSize,
    setOutputFontSize,
    setTerminalFontSize,
  } = useFontSizeControls();
  const pendingFindRequest = useUiStore((s) => s.pendingFindRequest);
  const setPendingFindRequest = useUiStore((s) => s.setPendingFindRequest);

  // Terminal tab state
  const activeWorkflowId = useUiStore((s) => s.activeWorkflowId);
  // Use a stable fallback key so standalone shells work even with no active workflow.
  const terminalWorkflowId = activeWorkflowId ?? SHELL_WORKFLOW_ID;
  const workflowScrollTargetId = activeWorkflowId ?? SHELL_WORKFLOW_ID;
  const savedOutputScrollTarget = useUiStore(
    (s) => s.outputScrollTargets[workflowScrollTargetId]
  );
  const setOutputScrollTarget = useUiStore((s) => s.setOutputScrollTarget);
  const activeOutputTab = useUiStore(
    (s) => s.activeOutputTabs[terminalWorkflowId] ?? OUTPUT_TABS.OUTPUT
  );
  const setActiveOutputTab = useUiStore((s) => s.setActiveOutputTab);
  const terminalActiveWorkflows = useUiStore((s) => s.terminalActiveWorkflows);
  const terminalSessions = useTerminalStore(
    (s) => s.sessions[terminalWorkflowId] ?? EMPTY_TERMINAL_SESSIONS
  );
  const activeTerminalSessionId = useTerminalStore(
    (s) => s.activeSessionIds[terminalWorkflowId] ?? null
  );
  const terminalRailCollapsed = useUiStore((s) => s.terminalRailCollapsed);
  const showTerminalTab = true;
  const terminalSessionActive = terminalActiveWorkflows.has(terminalWorkflowId);

  // Compact terminal header: shown when there is exactly one session (rail is hidden)
  // OR when the session rail is collapsed (user narrowed it). In both cases the full
  // title isn't visible in the rail, so we surface it in the header instead.
  const isTerminalCompact =
    activeOutputTab === OUTPUT_TABS.TERMINAL &&
    terminalSessions.length > 0 &&
    (terminalSessions.length === 1 || terminalRailCollapsed);
  const activeTerminalSession =
    terminalSessions.find((s) => s.id === activeTerminalSessionId) ??
    terminalSessions[0] ??
    null;
  const outputVirtualizationRowThreshold = useSettingsStore(
    (s) => s.globalSettings.outputVirtualizationRowThreshold
  );
  const collapsedToolOutputLineCount = useSettingsStore(
    (s) => s.globalSettings.collapsedToolOutputLineCount
  );
  const wordWrap = useSettingsStore((s) => s.globalSettings.wordWrap);
  const effectiveHarness = useSettingsStore((s) => s.getEffectiveHarness());
  const harnessColorSettings = useSettingsStore(
    (s) => s.globalSettings.harnessColors
  );
  const stepColorMode = useSettingsStore((s) => s.globalSettings.stepColorMode);
  const atomicContextReferences = useSettingsStore(
    (s) => s.globalSettings.atomicContextReferences
  );

  const [headerRef, isHeaderNarrow] = useElementNarrow<HTMLElement>(
    OUTPUT_SECTION_HEADER_NARROW_THRESHOLD
  );
  const [veryNarrowRef, isHeaderVeryNarrow] = useElementNarrow<HTMLElement>(
    OUTPUT_SECTION_HEADER_VERY_NARROW_THRESHOLD
  );
  const [minimalRef, isHeaderMinimal] = useElementNarrow<HTMLElement>(
    OUTPUT_SECTION_HEADER_MINIMAL_THRESHOLD
  );
  const mergedHeaderRef = useCallback(
    (node: HTMLElement | null) => {
      headerRef(node);
      veryNarrowRef(node);
      minimalRef(node);
    },
    [headerRef, veryNarrowRef, minimalRef]
  );

  const outputRef = useRef<HTMLDivElement>(null);
  // The callback ref measures during commit, before the first paint and before
  // the virtualizer can cache row geometry. This preserves the reason the old
  // code used a layout effect: an unmeasured pane falls back to 760px, which
  // can under-count wrapping by the same factor on a phone. On 2026-08-13 one
  // diff estimated 2767px and measured 4914px (78% under) when it was measured
  // before the real width landed; neighboring rows were within 15%. The old
  // effect also observed every animation frame and synchronously measured a
  // 6,000-row, million-pixel scroll canvas on each commit. The tier hook keeps
  // the callback-ref timing while limiting state updates to bucket changes;
  // refs keep scroll correction and the live DOM node out of the dependency
  // cycle that previously re-subscribed the observer after every measurement.
  const [outputResizeActivityRef, isOutputResizing] =
    useElementResizeActivity<HTMLDivElement>();
  const [outputContentRef, outputContentWidthBucket] = useElementTier<
    number,
    HTMLDivElement
  >(bucketOutputContentWidth, 0, isOutputResizing);
  const outputContentWidth =
    outputContentWidthBucket * OUTPUT_CONTENT_WIDTH_BUCKET;
  const outputDiffViewType: DiffViewType =
    outputContentWidth >= DIFF_SPLIT_VIEW_THRESHOLD
      ? DIFF_VIEW_TYPES.SPLIT
      : DIFF_VIEW_TYPES.UNIFIED;
  const mergedOutputRef = useCallback(
    (node: HTMLDivElement | null) => {
      outputRef.current = node;
      outputResizeActivityRef(node);
      outputContentRef(node);
    },
    [outputContentRef, outputResizeActivityRef]
  );
  const sectionRef = useRef<HTMLElement>(null);
  const autoscrollEnabled = useRef(true);
  const isProgrammaticScroll = useRef(false);
  const previousOutputContentWidthRef = useRef(0);
  const lastUserScrollInputAtRef = useRef<number | null>(null);
  const getVirtualItemsRef = useRef<() => readonly { index: number }[]>(
    () => []
  );
  const pendingNavigationRef = useRef<PendingNavigationState | null>(null);
  const navigationFrameRef = useRef<number | null>(null);
  const scrollTargetRef = useRef<OutputScrollTarget>(
    savedOutputScrollTarget ?? DEFAULT_OUTPUT_SCROLL_TARGET
  );
  const applyScrollTargetRef = useRef<
    (
      phase: string,
      options?: { force?: boolean }
    ) => {
      resolved: boolean;
      appliedDelta: number;
    }
  >(() => ({ resolved: false, appliedDelta: 0 }));
  // The pin effects below must run before useOutputScrollTarget's layout
  // effect, so they reach its setter through a ref. They must use the setter
  // rather than write `scrollTargetRef` alone: it also stores the target, and a
  // stale stored target is what a later view restore would bring back.
  const setCurrentScrollTargetRef = useRef<
    (target: OutputScrollTarget, reason: string) => void
  >(() => {});
  const commitScrollTargetFromViewportRef = useRef<(reason: string) => void>(
    () => {}
  );
  // Populated from useOutputVirtualization below; lets the scroll-seek restore
  // (which runs first in source order) drain deferred measurements synchronously
  // before it re-anchors the viewport.
  const flushPendingScrollMeasurementsRef = useRef<() => void>(() => {});
  const lastScrollEventAtRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef<number | null>(null);
  // The exact scrollTop applyScrollTarget last wrote, so the scroll event it
  // produces can be identified as ours by position however late it lands.
  // Cleared by the first scroll event that does not match it.
  const lastProgrammaticScrollTopRef = useRef<number | null>(null);
  // scrollTop as of the last scroll event of ANY verdict, including the ones
  // handleScroll drops. Diagnostics only: lastScrollTopRef deliberately tracks
  // just the user-attributed ones, which leaves gaps exactly where the pane
  // misbehaves.
  const lastObservedScrollTopRef = useRef<number | null>(null);
  const measurementVersionRefForScrollSeek = useRef(0);
  const virtualRowsLengthRef = useRef(0);
  const getRowEstimateStatsRef = useRef<() => unknown[]>(() => []);
  // Set true during flush so TanStack's rAF-deferred scroll corrections don't
  // re-activate the scroll freeze in handleScroll.
  const isMeasurementFlushInProgressRef = useRef(false);
  // Tracks the row count at the last auto-scroll so we can distinguish "new
  // rows arrived" (scroll) from "same rows re-rendered" (don't scroll).
  const lastAutoScrollRowCountRef = useRef(0);
  // Collapse hides the output pane with display:none, which reports a transient
  // width of 0. Suppress width/scroll bookkeeping during that transition so we
  // do not re-anchor the viewport against a disappearing pane.
  const suppressOutputLayoutWorkRef = useRef(outputCollapsed);
  // Suppresses TanStack Virtual's internal scroll corrections for 1 s after navigation
  // completes. Without this, new rows entering the virtual window post-navigation
  // repeatedly trigger corrections that oscillate the scroll position.
  const postNavSettlingRef = useRef(false);
  const postNavSettlingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  // Build chronologically sorted list of all messages from the single ordered entries array.
  const isExecutionActive =
    executionState === EXECUTION_STATES.RUNNING ||
    executionState === EXECUTION_STATES.CANCELLING;
  // A history view never grows, even while another run executes.
  const isOutputLive = isExecutionActive && !isViewingHistory;
  // Changes stay viewable while the run executes; only applying undo/redo is
  // refused, by the dialog (and again by the extension host).
  const showChangeActions = !isManagedWorktreeUndoUnavailable(
    displayedRunBanner?.worktree
  );
  const undoBlockedReason =
    !isViewingHistory && IN_FLIGHT_EXECUTION_STATES.has(executionState)
      ? IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE
      : undefined;

  // Forward refs let useOutputRowsModel call the real invalidation/measurement
  // logic even though that logic is defined later (it depends on rowVirtualizer,
  // which itself depends on `rows`). Same forward-reference pattern as
  // applyScrollTargetRef / commitScrollTargetFromViewportRef below.
  const invalidateMeasuredRowImplRef = useRef<(rowKey: string) => void>(
    () => {}
  );
  const invalidateMeasuredRowForUserResizeImplRef = useRef<
    (rowKey: string) => void
  >(() => {});
  const clearMeasurementsImplRef = useRef<() => void>(() => {});
  const invalidateMeasuredRowForRowModel = useCallback(
    (rowKey: string) => invalidateMeasuredRowImplRef.current(rowKey),
    []
  );
  const invalidateMeasuredRowForUserResizeForRowModel = useCallback(
    (rowKey: string) =>
      invalidateMeasuredRowForUserResizeImplRef.current(rowKey),
    []
  );
  const handleDiffViewReset = useCallback(() => {
    clearMeasurementsImplRef.current();
  }, []);

  const {
    allMessages,
    rows,
    runViewPageRowIndices,
    runViewProtectedPageIds,
    uniqueStepTargets,
    stepOutputsMap,
    lastCliIndexPerStep,
    firstRowIndexByTarget,
    anchorRowIndexByTarget,
    anchorRowIndexByAttempt,
    attemptsByTarget,
    attemptKeyOf,
    contentRowCount,
    visibleContentRowCount,
    anyDiffCollapsed,
    bashExpansionState,
    handleDiffCollapsedChange,
    handleDiffGapExpand,
    handleToolCallExpansionChange,
    handleBashExpansionChange,
    handleScriptVerdictExpansionChange,
    handleScriptOutputExpansionChange,
  } = useOutputRowsModel({
    importedSequenceBoundary,
    isViewingHistory,
    historyOutputs,
    liveOrderedEntries,
    liveActivityEntries,
    steps,
    parallelGroups,
    activeStepIndices,
    finalStep,
    effectiveHarness,
    stepColorMode,
    harnessColorSettings,
    streamingChunks,
    finalStepStreamingChunks,
    isExecutionActive,
    showChangeActions,
    workspaceSnapshots,
    finalStepWorkspaceSnapshots,
    undoRecords,
    diffsCollapsed,
    diffResetVersion,
    outputDiffViewType,
    outputFontSize,
    outputContentWidth,
    collapsedToolOutputLineCount,
    wordWrap,
    invalidateMeasuredRow: invalidateMeasuredRowForRowModel,
    invalidateMeasuredRowForUserResize:
      invalidateMeasuredRowForUserResizeForRowModel,
    onDiffViewReset: handleDiffViewReset,
  });

  const outputContentFilters = useOutputContentFilters(
    outputFilterAddressKey,
    rows
  );
  const outputExport = useOutputExport({
    filters: outputContentFilters,
    hiddenAttemptKeys:
      hiddenOutputEntry?.hiddenAttemptKeys ?? EMPTY_HIDDEN_ATTEMPT_KEYS,
    attemptKeyOf,
    allMessages,
    currentStep,
    executionState,
    fileName,
    finalStep,
    historyOrderedEntries: historyOutputs?.orderedEntries,
    liveOrderedEntries,
    hiddenTargetKeys:
      hiddenOutputEntry?.hiddenTargetKeys ?? EMPTY_HIDDEN_TARGET_KEYS,
    isViewingHistory,
    steps,
    totalSteps,
  });

  const outputViewKey = useOutputViewIdentity({
    isViewingHistory,
    displayedRunRef,
  });
  const rowRenderIdentity = `${fileName ?? ""}:${outputViewKey}:${outputFilterVersion}`;
  const scrollSeekRowsRef = useRef(rows);
  scrollSeekRowsRef.current = rows;
  const isOutputVirtualizedRef = useRef(false);

  const {
    outputOverscan,
    outputOverscanRef,
    renderedScrollSeekIndices,
    scheduleOverscanRestore,
    scrollSeekPlaceholderActive,
    scrollSeekPlaceholderRef,
    scrollSeekRestoreRequestedAtRef,
    updateScrollSeekForScroll,
    handleWheel,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
  } = useOutputScrollSeek({
    applyScrollTargetRef,
    commitScrollTargetFromViewportRef,
    flushPendingScrollMeasurementsRef,
    getRowEstimateStats: () => getRowEstimateStatsRef.current(),
    getVirtualItemsRef,
    hasOutput: rows.length > 0,
    isOutputVirtualizedRef,
    lastScrollEventAtRef,
    lastUserScrollInputAtRef,
    measurementVersion: measurementVersionRefForScrollSeek.current,
    outputRef,
    rows,
    rowsRef: scrollSeekRowsRef,
    virtualRowsLength: virtualRowsLengthRef.current,
  });

  const selectedRows = useOutputTextSelection(outputRef);

  const {
    clearMeasurements,
    flushPendingScrollMeasurements,
    getRowEstimateStats,
    hasPendingMeasurements,
    handleOutputProfilerRender,
    invalidateMeasuredRow,
    invalidateMeasuredRowForUserResize,
    isNonVirtualOutputStaging,
    isOutputScrollSeeking,
    isOutputVirtualized,
    measureRowElement,
    measureStaticRowElement,
    measurementVersion,
    measurementVersionRef,
    nonVirtualRows,
    nonVirtualSpacerHeight,
    rowLayout,
    rowVirtualizer,
    rowsRef,
    schedulePendingMeasurementFlush,
    selectionHeldRange,
    virtualRows,
  } = useOutputVirtualization({
    applyScrollTargetRef,
    getVirtualItemsRef,
    isProgrammaticScrollRef: isProgrammaticScroll,
    isMeasurementFlushInProgressRef,
    lastScrollEventAtRef,
    outputCollapsed,
    outputContentWidth,
    outputFontSize,
    outputOverscan,
    outputOverscanRef,
    outputRef,
    outputVirtualizationRowThreshold,
    rowRenderIdentity,
    rows,
    scrollSeekPlaceholderActive,
    scrollSeekRestoreRequestedAtRef,
    scrollTargetRef,
    selectedRows,
  });
  flushPendingScrollMeasurementsRef.current = flushPendingScrollMeasurements;

  useRunViewPageEviction({
    rowIndicesByPage: runViewPageRowIndices,
    protectedPageIds: runViewProtectedPageIds,
    firstVisibleRow: virtualRows[0]?.index ?? -1,
    lastVisibleRow: virtualRows[virtualRows.length - 1]?.index ?? -1,
  });

  useRunViewPageFetcher({
    rows,
    rowLayout,
    outputRef,
    scrollSeekPlaceholderActive,
    scrollSeekPlaceholderRef,
    pendingNavigationRef,
  });

  isOutputVirtualizedRef.current = isOutputVirtualized;
  measurementVersionRefForScrollSeek.current = measurementVersion;
  virtualRowsLengthRef.current = virtualRows.length;
  getRowEstimateStatsRef.current = getRowEstimateStats;
  clearMeasurementsImplRef.current = clearMeasurements;
  invalidateMeasuredRowImplRef.current = invalidateMeasuredRow;
  invalidateMeasuredRowForUserResizeImplRef.current =
    invalidateMeasuredRowForUserResize;

  // Diff gap expansion inserts hidden hunk lines *above* the clicked "Show N
  // more" button, growing the diff row's own height without moving the row's
  // top. The anchor lock's row-top-based correction below only reacts to rows
  // resizing *above* the committed anchor, so when the anchor is this diff
  // row itself — routine once a diff exceeds the viewport, since it is then
  // the only thing visible — nothing corrects for content shifting inside it,
  // and the click point jumps by however many lines were revealed. Re-pointing
  // the committed target's viewportOffsetPx by the measured height delta
  // *before* the lock's own layout effect resolves it lets the lock apply the
  // compensation itself on its next resolve, which keeps it the pane's sole
  // scrollTop writer — this effect must be registered before useOutputScrollTarget
  // below so React runs it first within the same commit.
  const pendingDiffGapExpansionRef = useRef<{
    rowKey: string;
    heightBefore: number;
  } | null>(null);

  const handleDiffGapExpandWithScrollPin = useCallback(
    (
      rowKey: string,
      diffKey: string,
      gapIndex: number,
      nextExpandedToLine: number
    ) => {
      const scrollElement = outputRef.current;
      const rowElement = scrollElement
        ? findRenderedRowElementByKey(scrollElement, rowKey)
        : null;
      if (rowElement) {
        pendingDiffGapExpansionRef.current = {
          rowKey,
          heightBefore: rowElement.getBoundingClientRect().height,
        };
      }
      handleDiffGapExpand(rowKey, diffKey, gapIndex, nextExpandedToLine);
    },
    [handleDiffGapExpand, outputRef]
  );

  useLayoutEffect(() => {
    const pending = pendingDiffGapExpansionRef.current;
    if (!pending) return;
    pendingDiffGapExpansionRef.current = null;

    const scrollElement = outputRef.current;
    const rowElement = scrollElement
      ? findRenderedRowElementByKey(scrollElement, pending.rowKey)
      : null;
    if (!scrollElement || !rowElement) return;

    const insertedHeightPx =
      rowElement.getBoundingClientRect().height - pending.heightBefore;
    const repointedTarget = resolveDiffGapExpansionScrollTarget(
      scrollTargetRef.current,
      pending.rowKey,
      insertedHeightPx
    );
    if (repointedTarget) {
      setCurrentScrollTargetRef.current(repointedTarget, "diff-gap-expansion");
    }
  }, [rows, scrollTargetRef, outputRef]);

  // A "Show full output" toggle sits above the text it controls, so the
  // section grows and shrinks *below* it; holding the toggle where it was
  // clicked is what keeps the click from moving anything the user was looking
  // at. The pane anchors on the toggle's row at the offset that puts the
  // toggle back at its clicked position. This also covers following the
  // bottom (which would otherwise push the toggle up by the growth) and a
  // sticky "Hide" clicked deep inside a long output (whose row then shrinks to
  // far above the viewport). Like the diff-gap pin above, it must run before
  // useOutputScrollTarget's layout effect in the same commit.
  const pendingTogglePinRef = useRef<{
    rowKey: string;
    section: string;
    toggleViewportTopPx: number;
  } | null>(null);

  const pinOutputToggle = useCallback(
    (toggle: HTMLElement) => {
      const scrollElement = outputRef.current;
      const rowKey =
        toggle.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
      const section = getEnclosingCollapsibleOutputSection(toggle);
      if (!scrollElement || !rowKey || !section) return;
      const pin = {
        rowKey,
        section,
        toggleViewportTopPx:
          toggle.getBoundingClientRect().top -
          scrollElement.getBoundingClientRect().top,
      };
      pendingTogglePinRef.current = pin;
      // The click's re-render commits before the next frame; a pin still
      // pending by then had nothing to hold and must not fire on some later,
      // unrelated rows update.
      requestAnimationFrame(() => {
        if (pendingTogglePinRef.current === pin) {
          pendingTogglePinRef.current = null;
        }
      });
    },
    [outputRef]
  );

  useLayoutEffect(() => {
    const pending = pendingTogglePinRef.current;
    if (!pending) return;
    pendingTogglePinRef.current = null;

    const scrollElement = outputRef.current;
    const rowElement = scrollElement
      ? findRenderedRowElementByKey(scrollElement, pending.rowKey)
      : null;
    const sectionElement = rowElement?.querySelector<HTMLElement>(
      collapsibleOutputSectionSelector(pending.section)
    );
    if (!rowElement || !sectionElement) return;

    // The toggle is the section's first line, so the section's own top is the
    // toggle's natural (unstuck) position within the row. A row target also
    // disarms autoscroll.
    setCurrentScrollTargetRef.current(
      resolveTogglePinScrollTarget(
        pending.rowKey,
        pending.toggleViewportTopPx,
        sectionElement.getBoundingClientRect().top -
          rowElement.getBoundingClientRect().top
      ),
      "output-toggle-pin"
    );
  }, [rows, outputRef]);

  // Live-output motion (row fade-in, autoscroll glide) runs only while a live
  // run streams into a visible pane; history, collapsed panes and the terminal
  // tab always land instantly.
  const isLiveOutputMotionEnabled =
    isExecutionActive &&
    !isViewingHistory &&
    !outputCollapsed &&
    activeOutputTab === OUTPUT_TABS.OUTPUT;
  const isLiveOutputMotionEnabledRef = useRef(isLiveOutputMotionEnabled);
  isLiveOutputMotionEnabledRef.current = isLiveOutputMotionEnabled;

  const { glideAfterScrollWrite, settleGlide } = useOutputAutoscrollGlide({
    autoscrollEnabledRef: autoscrollEnabled,
    isEnabledRef: isLiveOutputMotionEnabledRef,
    outputRef,
    pendingNavigationRef,
    scrollSeekPlaceholderRef,
  });

  useOutputRowEntrance({
    autoscrollEnabledRef: autoscrollEnabled,
    isEnabled: isLiveOutputMotionEnabled,
    outputRef,
    rowRenderIdentity,
    rows,
  });

  const {
    applyScrollTarget,
    scheduleScrollTargetCommit,
    setCurrentScrollTarget,
  } = useOutputScrollTarget({
    applyScrollTargetRef,
    autoscrollEnabledRef: autoscrollEnabled,
    bottomThresholdPx: OUTPUT_AUTOSCROLL_REARM_THRESHOLD_PX,
    commitMaxRetries: OUTPUT_SCROLL_TARGET_COMMIT_MAX_RETRIES,
    commitScrollTargetFromViewportRef,
    defaultTarget: DEFAULT_OUTPUT_SCROLL_TARGET,
    isOutputLive,
    isProgrammaticScrollRef: isProgrammaticScroll,
    lastProgrammaticScrollTopRef,
    lastScrollEventAtRef,
    lastScrollTopRef,
    lastUserScrollInputAtRef,
    layoutApplyTrigger: `${measurementVersion}:${outputOverscan}:${rows.length}:${scrollSeekPlaceholderActive}`,
    onScrollTopWritten: glideAfterScrollWrite,
    outputOverscanRef,
    outputRef,
    pendingNavigationRef,
    rowLayout,
    rowVirtualizer,
    rows,
    rowsRef,
    restoreTrigger: rowRenderIdentity,
    savedOutputScrollTarget,
    scrollTargetRef,
    setOutputScrollTarget,
    settleScrollMotion: settleGlide,
    userScrollInputGraceMs: OUTPUT_USER_SCROLL_INPUT_GRACE_MS,
    workflowScrollTargetId,
  });
  setCurrentScrollTargetRef.current = setCurrentScrollTarget;

  useEffect(() => {
    if (!outputCollapsed) {
      suppressOutputLayoutWorkRef.current = false;
    }
  }, [outputCollapsed]);

  // Keep scroll correction on the same layout clock as the old measurement,
  // but only after a bucket changes. The old effect also measured a 6,000-row,
  // million-pixel scroll canvas on every frame of a drag; the tier hook now
  // owns measurement and this effect only reacts to meaningful geometry.
  useLayoutEffect(() => {
    const previousWidth = previousOutputContentWidthRef.current;
    previousOutputContentWidthRef.current = outputContentWidth;
    if (
      outputCollapsed ||
      suppressOutputLayoutWorkRef.current ||
      outputContentWidth <= 0 ||
      previousWidth <= 0 ||
      previousWidth === outputContentWidth
    ) {
      return;
    }
    applyScrollTargetRef.current("width-change");
  }, [outputCollapsed, outputContentWidth]);

  useEffect(() => {
    if (outputContentWidth <= 0) {
      return;
    }
    // Keep a small live buffer during width resize so expanding the pane can
    // reveal nearby rows above/below the pinned row without rendering the full
    // idle range on every pointer move.
    scheduleOverscanRestore();
  }, [
    outputContentWidth,
    outputDiffViewType,
    outputFontSize,
    scheduleOverscanRestore,
  ]);

  // When switching between live output and a history run (including when the
  // viewed run changes), the same row keys can appear with very different
  // heights — e.g., a row measured as 500 px during a live run where diffs were
  // expanded will still be in the cache when the same run is opened in history
  // view with diffs collapsed (74 px estimate).  Flush the cache so rowLayout
  // re-estimates from scratch for the incoming content. A continuation that
  // promotes a run's history into its live view keeps the same rows, so the
  // view key (and the cache) survives it.
  const previousOutputViewKey = useRef(outputViewKey);
  useEffect(() => {
    if (previousOutputViewKey.current === outputViewKey) return;
    previousOutputViewKey.current = outputViewKey;
    clearMeasurements();
  }, [clearMeasurements, outputViewKey]);

  // Smart scroll: detect user scrolling away from bottom
  const handleScroll = useCallback(() => {
    const el = outputRef.current;
    if (!el) return;

    const lastProgrammaticScrollTop = lastProgrammaticScrollTopRef.current;
    const hasRecentUserScrollInput =
      lastUserScrollInputAtRef.current != null &&
      performance.now() - lastUserScrollInputAtRef.current <=
        OUTPUT_USER_SCROLL_INPUT_GRACE_MS;
    // Attribute first, branch second. Every guard below used to be a bare early
    // return, so the three that fire during a settle left no trace at all —
    // which is why the ~116px of unexplained scrollTop movement between the
    // lock's own applies on 2026-08-13 00:26:00 could not be pinned on anyone.
    // See classifyOutputScrollEvent for the verdict order.
    const verdict = classifyOutputScrollEvent({
      hasRecentUserScrollInput,
      isLayoutWorkSuppressed: suppressOutputLayoutWorkRef.current,
      isMeasurementFlushInProgress: isMeasurementFlushInProgressRef.current,
      isProgrammaticScrollFlagRaised: isProgrammaticScroll.current,
      lastProgrammaticScrollTop,
      scrollTop: el.scrollTop,
    });

    if (
      shouldLogScrollAttribution(verdict === OUTPUT_SCROLL_VERDICTS.userScroll)
    ) {
      const previousObservedScrollTop = lastObservedScrollTopRef.current;
      logProfilerEvent("scrollAttribution", {
        verdict,
        scrollTop: el.scrollTop,
        lastProgrammaticScrollTop,
        // The load-bearing field. The anchor lock is the pane's only writer, so
        // outside a user scroll the pane should sit exactly where the lock last
        // put it. A non-zero value on any verdict other than user-scroll means a
        // third party moved scrollTop, and its sign and size name the culprit.
        unattributedDeltaPx:
          lastProgrammaticScrollTop == null
            ? null
            : el.scrollTop - lastProgrammaticScrollTop,
        // Movement since the previous scroll event *of any verdict*, so a burst
        // reads as a trajectory rather than as disconnected samples.
        deltaSinceLastEventPx:
          previousObservedScrollTop == null
            ? null
            : el.scrollTop - previousObservedScrollTop,
        sinceLastScrollEventMs:
          lastScrollEventAtRef.current == null
            ? null
            : performance.now() - lastScrollEventAtRef.current,
        hasRecentUserScrollInput,
      });
    }
    // Tracked for every event including the dropped ones — that continuity is
    // the whole point of classifying before returning.
    lastObservedScrollTopRef.current = el.scrollTop;

    if (verdict === OUTPUT_SCROLL_VERDICTS.suppressedLayoutWork) {
      return;
    }
    if (verdict === OUTPUT_SCROLL_VERDICTS.programmaticFlag) {
      // Still run the latch so a user wheel mid-programmatic-scroll correctly
      // disables auto-scroll. Without this, the flag stays armed and the
      // auto-scroll effect fires again on the next measurementVersion bump.
      // Attribution is strict here: only a *recent real input event* counts, so
      // the pane's own pinning writes can never release their own latch.
      autoscrollEnabled.current = nextAutoscrollArmed({
        distanceFromBottomPx: getDistanceFromBottomPx(el),
        viewportHeightPx: el.clientHeight,
        isArmed: autoscrollEnabled.current,
        movedUp:
          lastScrollTopRef.current != null &&
          el.scrollTop < lastScrollTopRef.current,
        isUserDriven: hasRecentUserScrollInput,
        isLive: isOutputLive,
      });
      return;
    }
    // TanStack's rAF-deferred scroll corrections fire during the flush window.
    // Suppress scroll-state updates for those so the freeze isn't re-activated,
    // which would cause partial scroll compensation (only first row compensated).
    if (verdict === OUTPUT_SCROLL_VERDICTS.measurementFlush) {
      return;
    }
    // Re-anchoring on an escaped echo is what turns a correction the lock made
    // into the pane's new resting place: on 2026-08-12 00:03:34 the lock
    // corrected -133px, its echo arrived 20ms later carrying scrollDeltaPx 0,
    // and the commit below adopted the corrected position (anchor offset 219.26
    // -> 296.72) — a jump that never returns.
    if (verdict === OUTPUT_SCROLL_VERDICTS.programmaticEcho) {
      return;
    }
    // A scroll we did not write invalidates the marker; keeping it would let a
    // later user scroll that happens to land on the same pixel be swallowed.
    lastProgrammaticScrollTopRef.current = null;

    const startedAt = performance.now();
    const now = startedAt;
    const previousScrollEventAt = lastScrollEventAtRef.current;
    const previousScrollTop = lastScrollTopRef.current;
    lastScrollEventAtRef.current = now;
    lastScrollTopRef.current = el.scrollTop;

    // Reschedule the pending-measurement flush on every scroll event so the
    // timer resets to 250ms after the LAST scroll (not the first).
    if (hasPendingMeasurements()) {
      schedulePendingMeasurementFlush();
    }
    const {
      isFastScroll,
      rawFastScroll,
      scrollDeltaPx,
      scrollGapMs,
      scrollVelocityPxMs,
      suppressedFastScroll,
    } = updateScrollSeekForScroll(
      el,
      previousScrollEventAt,
      previousScrollTop,
      now
    );
    const atBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight <=
      OUTPUT_AUTOSCROLL_REARM_THRESHOLD_PX;
    // Everything reaching this point is a scroll we did not initiate: the
    // programmatic and measurement-flush paths returned above. Keyboard and
    // scrollbar-drag scrolling produce no wheel/touch stamp, so attribution
    // can't be narrowed further than that — the `movedUp` + release-distance
    // requirement is what keeps virtualizer corrections from unpinning the view.
    autoscrollEnabled.current = nextAutoscrollArmed({
      distanceFromBottomPx: getDistanceFromBottomPx(el),
      viewportHeightPx: el.clientHeight,
      isArmed: autoscrollEnabled.current,
      movedUp: previousScrollTop != null && el.scrollTop < previousScrollTop,
      isUserDriven: true,
      isLive: isOutputLive,
    });

    // Immediately track the live scroll position so layout effects always apply
    // the current position, not a stale pre-scroll target. This covers momentum
    // scroll where the debounced commit hasn't fired yet. We only update the ref
    // here; the store write is still deferred via scheduleScrollTargetCommit.
    // The latch — not raw `atBottom` — decides, so a pane that grew out from
    // under a pinned viewport keeps its bottom target instead of pinning itself
    // to whichever row happened to be on screen that frame.
    if (autoscrollEnabled.current) {
      scrollTargetRef.current = DEFAULT_OUTPUT_SCROLL_TARGET;
    } else {
      settleGlide();
      const anchor = captureViewportRowAnchor(el, "visible-top");
      if (anchor) {
        scrollTargetRef.current = {
          kind: "row",
          rowKey: anchor.rowKey,
          viewportOffsetPx: anchor.offsetTop,
        };
      }
    }

    scheduleScrollTargetCommit("user-scroll-settled");
    if (previousScrollEventAt != null) {
      const gapMs = scrollGapMs;
      if (shouldLogScrollFrame(gapMs)) {
        logProfilerEvent("scroll", {
          gapMs,
          scrollDeltaPx,
          scrollVelocityPxMs,
          rawFastScroll,
          isFastScroll,
          suppressedFastScroll,
          scrollTop: el.scrollTop,
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          atBottom,
          virtualRows: rowVirtualizer.getVirtualItems().length,
          overscan: outputOverscanRef.current,
          scrollSeekPlaceholder: scrollSeekPlaceholderRef.current,
          totalRows: rowsRef.current.length,
        });
      }
    }
    const durationMs = performance.now() - startedAt;
    const profilerState = getProfilerState();
    if (profilerState.enabled && durationMs >= profilerState.slowThresholdMs) {
      logProfilerEvent("scrollHandler", {
        durationMs,
        scrollDeltaPx,
        scrollVelocityPxMs,
        rawFastScroll,
        isFastScroll,
        suppressedFastScroll,
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        atBottom,
        virtualRows: rowVirtualizer.getVirtualItems().length,
        overscan: outputOverscanRef.current,
        scrollSeekPlaceholder: scrollSeekPlaceholderRef.current,
        totalRows: rowsRef.current.length,
      });
    }
  }, [
    hasPendingMeasurements,
    isOutputLive,
    outputOverscanRef,
    rowVirtualizer,
    rowsRef,
    schedulePendingMeasurementFlush,
    scheduleScrollTargetCommit,
    scrollSeekPlaceholderRef,
    settleGlide,
    updateScrollSeekForScroll,
  ]);

  const { navigationController, navigationPendingRowIndex } =
    useOutputNavigation({
      autoscrollEnabledRef: autoscrollEnabled,
      anchorRowIndexByTarget,
      anchorRowIndexByAttempt,
      finalizeSettlingDelayMs: 1000,
      firstRowIndexByTarget,
      isOutputVirtualized,
      isProgrammaticScrollRef: isProgrammaticScroll,
      lastScrollTopRef,
      maxAlignmentAttempts: MAX_NAV_ALIGNMENT_ATTEMPTS,
      maxStabilizationMs: MAX_NAVIGATION_STABILIZATION_MS,
      measurementVersion,
      measurementVersionRef,
      navigationFrameRef,
      outputRef,
      pendingNavigationRef,
      postNavSettlingRef,
      postNavSettlingTimerRef,
      rowLayout,
      rowVirtualizer,
      rows,
      setCurrentScrollTarget,
    });

  // A history-search result shows the attempt it came from, if that is hidden.
  // This runs before find picks a match, and only while the request waits, so
  // a later hide by the reader sticks.
  const revealForFind = useMemo(() => {
    if (!pendingFindRequest?.preferredTarget) return undefined;
    const targetKey = getTargetKey(
      toOutputMessageTarget(pendingFindRequest.preferredTarget)
    );
    const { runIndex, attemptIndex } = pickOutputAttempt(pendingFindRequest);
    return findOutputReveal(
      outputFilterAddressKey,
      getOutputFilterEntry(outputFilters, outputFilterAddressKey),
      targetKey,
      runIndex === undefined
        ? undefined
        : getAttemptRowKeyBase(targetKey, runIndex, attemptIndex, undefined),
      attemptsByTarget.get(targetKey)
    );
  }, [
    attemptsByTarget,
    outputFilterAddressKey,
    outputFilters,
    pendingFindRequest,
  ]);

  // A history-search hit that a filter folded into a collapsed stub is not in
  // any rendered row, so find cannot land on it. The request waits while the
  // one stub holding the hit opens, and reaches find once the rows rebuild.
  const findCaseSensitiveRef = useRef(false);
  const stubToExpandForFind = useMemo(() => {
    const target = pendingFindRequest?.preferredTarget
      ? toOutputMessageTarget(pendingFindRequest.preferredTarget)
      : undefined;
    if (!pendingFindRequest || !target) return undefined;
    const { query } = pendingFindRequest;
    const caseSensitive = findCaseSensitiveRef.current;
    const renderedInTarget = findOutputMatches(
      rows,
      query,
      caseSensitive
    ).filter(
      (match) =>
        match.target?.kind === target.kind &&
        match.target.index === target.index
    );
    const attempt = pickOutputAttempt(pendingFindRequest);
    if (attempt.runIndex !== undefined) {
      if (
        renderedInTarget.some((match) => isSameOutputAttempt(match, attempt))
      ) {
        return undefined;
      }
      const stubKey = findCollapsedRunHoldingMatch(
        rows,
        query,
        caseSensitive,
        target,
        attempt
      );
      if (stubKey) return stubKey;
      // The attempt has no match anywhere: fall back to the step.
    }
    return renderedInTarget.length > 0
      ? undefined
      : findCollapsedRunHoldingMatch(rows, query, caseSensitive, target);
  }, [pendingFindRequest, rows]);

  const {
    state: findState,
    setState: setFindState,
    open: openFind,
    close: closeFind,
    search: runSearch,
    navigate: navigateFind,
    handleKeyDown: handleFindKeyDown,
    rowDecorations,
    activeMatch,
  } = useOutputFind(
    rows,
    (match) =>
      navigationController.scrollToRowIndex(match.rowIndex, {
        align: "center",
        revealActiveFindMatch: true,
      }),
    pendingFindRequest && !revealForFind && !stubToExpandForFind
      ? {
          query: pendingFindRequest.query,
          preferredTarget: pendingFindRequest.preferredTarget
            ? toOutputMessageTarget(pendingFindRequest.preferredTarget)
            : undefined,
          ...pickOutputAttempt(pendingFindRequest),
        }
      : null
  );
  findCaseSensitiveRef.current = findState.caseSensitive;

  useEffect(() => {
    if (revealForFind) {
      revealForFind();
      return;
    }
    if (stubToExpandForFind) {
      useUiStore
        .getState()
        .toggleExpandedHiddenRun(outputFilterAddressKey, stubToExpandForFind);
      return;
    }
    if (pendingFindRequest !== null) {
      setPendingFindRequest(null);
    }
  }, [
    outputFilterAddressKey,
    pendingFindRequest,
    revealForFind,
    setPendingFindRequest,
    stubToExpandForFind,
  ]);

  const handleOpenFind = useCallback(() => {
    if (activeOutputTab !== OUTPUT_TABS.OUTPUT) {
      setActiveOutputTab(terminalWorkflowId, OUTPUT_TABS.OUTPUT);
    }
    openFind();
  }, [activeOutputTab, openFind, setActiveOutputTab, terminalWorkflowId]);

  const handleToggleFind = useCallback(() => {
    if (findState.isOpen) {
      closeFind();
      return;
    }
    handleOpenFind();
  }, [closeFind, findState.isOpen, handleOpenFind]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isFindShortcut(event)) return;
      if (useUiStore.getState().globalSettingsOpen) return;
      // Let CodeMirror handle its own find when a prompt editor is focused —
      // its capture-phase handler runs first and opens the search panel.
      const target = event.target;
      if (target instanceof Element && target.closest(".cm-editor")) return;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      handleOpenFind();
    };

    // Capture phase: run before VS Code's webview keydown forwarding and
    // before bubbling reaches anything else, so Ctrl+F is scoped to this view.
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, [handleOpenFind]);

  // Auto-scroll effect — only fires for genuine new AI output, not layout changes.
  // measurementVersion is intentionally excluded: virtualizer height corrections
  // are layout-only and must not override the user's scroll position.
  useEffect(() => {
    const prevRowCount = lastAutoScrollRowCountRef.current;
    lastAutoScrollRowCountRef.current = rows.length;

    if (
      suppressOutputLayoutWorkRef.current ||
      !autoscrollEnabled.current ||
      !outputRef.current ||
      rows.length === 0
    ) {
      return;
    }

    // When execution is not active, only scroll if rows actually increased
    // (e.g. initial content load). Layout-only re-renders keep the same count
    // and must not snap the viewport back to the bottom.
    if (!isExecutionActive && rows.length <= prevRowCount) {
      return;
    }

    // Following live output always means following the bottom, parallel
    // groups included: the newest output lands at the end of the list, and
    // pinning anything else moves a pane the user parked at the bottom.
    setCurrentScrollTarget(
      DEFAULT_OUTPUT_SCROLL_TARGET,
      OUTPUT_SCROLL_APPLY_PHASES.AUTO_SCROLL
    );
    applyScrollTarget(OUTPUT_SCROLL_APPLY_PHASES.AUTO_SCROLL);
  }, [
    applyScrollTarget,
    rows,
    streamingChunks,
    finalStepStreamingChunks,
    isExecutionActive,
    scrollTargetRef,
    setCurrentScrollTarget,
  ]);

  const hasOutput = rows.length > 0;
  const isNavigationTargetVirtualized =
    isOutputVirtualized &&
    navigationPendingRowIndex != null &&
    virtualRows.some((row) => row.index === navigationPendingRowIndex);
  const renderedVirtualRowsIdentityRef = useRef<string | null>(null);
  const hasRenderedVirtualRowsForCurrentIdentity =
    renderedVirtualRowsIdentityRef.current === rowRenderIdentity;

  useLayoutEffect(() => {
    if (isOutputVirtualized && virtualRows.length > 0) {
      renderedVirtualRowsIdentityRef.current = rowRenderIdentity;
    }
  }, [isOutputVirtualized, rowRenderIdentity, virtualRows.length]);

  const isOutputRenderPending =
    !isOutputScrollSeeking &&
    (isNonVirtualOutputStaging ||
      (isOutputVirtualized &&
        ((hasOutput &&
          rows.length >= LARGE_WORKFLOW_ROW_THRESHOLD &&
          virtualRows.length === 0 &&
          !hasRenderedVirtualRowsForCurrentIdentity) ||
          (navigationPendingRowIndex !== null &&
            !isNavigationTargetVirtualized))));
  const showVirtualizationOverlay = useDelayedFlag(
    isOutputRenderPending,
    RENDERING_OVERLAY_SHOW_DELAY_MS
  );

  useEffect(() => {
    if (
      activeOutputTab !== OUTPUT_TABS.OUTPUT ||
      executionState !== EXECUTION_STATES.RUNNING ||
      (!isViewingHistory && !historyOutputs)
    ) {
      return;
    }

    useWorkflowStore.getState().clearHistoryOutputs();
    useUiStore.getState().clearHistoryView();
  }, [
    activeOutputTab,
    activeWorkflowId,
    executionState,
    historyOutputs,
    isViewingHistory,
  ]);

  const outputUndo = useOutputUndoActions({
    importedSequenceBoundary,
    allMessages,
    showChangeActions,
    finalStepWorkspaceSnapshots,
    parallelGroups,
    historyOutputs,
    isViewingHistory,
    lastCliIndexPerStep,
    stepOutputsMap,
    undoRecords,
    uniqueStepTargets,
    workspaceSnapshots,
  });
  const {
    closeMinimapDialog,
    closeWorkflowDialog,
    handleFileUndo,
    handlePromptView,
    handleWorkflowView,
    minimapDialogState,
    openMinimapDialog,
    workflowDialogState,
    workflowChangeSummary,
  } = outputUndo;

  const useCompactOutputHeaderLabels = isHeaderNarrow;

  // Resolved once for everything in the pane that shows bookmarks.
  const outputBookmarks = useResolvedOutputBookmarks(rows);
  const bookmarkPlacements = useMemo(
    () =>
      locateOutputBookmarks({
        resolved: outputBookmarks,
        rows,
        allMessages,
        attemptKeyOf,
        anchorRowIndexByTarget,
        hiddenTargetKeys:
          hiddenOutputEntry?.hiddenTargetKeys ?? EMPTY_HIDDEN_TARGET_KEYS,
      }),
    [
      allMessages,
      anchorRowIndexByTarget,
      attemptKeyOf,
      hiddenOutputEntry?.hiddenTargetKeys,
      outputBookmarks,
      rows,
    ]
  );

  const { minimapSteps, stepScrollFractions, minimapBookmarks } =
    useOutputMinimapModel({
      allMessages,
      bookmarkPlacements,
      showChangeActions,
      finalStep,
      parallelGroups,
      finalStepWorkspaceSnapshots,
      anchorRowIndexByTarget,
      firstRowIndexByTarget,
      hiddenAtMs: hiddenOutputEntry?.hiddenAtMs ?? EMPTY_HIDDEN_AT_MS,
      hiddenTargetKeys:
        hiddenOutputEntry?.hiddenTargetKeys ?? EMPTY_HIDDEN_TARGET_KEYS,
      historyOutputs,
      isViewingHistory,
      lastCliIndexPerStep,
      onOpenMinimapDialog: openMinimapDialog,
      outputFontSize,
      rowLayout,
      rows,
      stepOutputsMap,
      steps,
      undoRecords,
      uniqueStepTargets,
      workspaceSnapshots,
    });

  // The minimap model already resolves "hidden but still producing output" per
  // step; the placeholder row shows the same signal, so derive it from there
  // rather than recomputing the newest-entry scan a second time.
  // Rows of single attempts compare their own attempt's output.
  const hiddenActivityKeys = useMemo(
    () =>
      new Set([
        ...minimapSteps
          .filter((step) => step.hasHiddenActivity)
          .map((step) => step.key),
        ...getAttemptKeysWithHiddenActivity(
          attemptsByTarget,
          hiddenOutputEntry?.hiddenAtMs ?? EMPTY_HIDDEN_AT_MS
        ),
      ]),
    [attemptsByTarget, hiddenOutputEntry?.hiddenAtMs, minimapSteps]
  );
  const toggleExpandedHiddenRun = useUiStore((s) => s.toggleExpandedHiddenRun);
  const toggleHiddenChildOutput = useUiStore((s) => s.toggleHiddenChildOutput);
  const handleFilteredRunToggle = useCallback(
    (rowKey: string) => toggleExpandedHiddenRun(outputFilterAddressKey, rowKey),
    [outputFilterAddressKey, toggleExpandedHiddenRun]
  );
  const setHiddenSubagents = useUiStore((s) => s.setHiddenSubagents);
  const hiddenSubagentKeys = useMemo(
    () => new Set(hiddenOutputEntry?.hiddenSubagentKeys),
    [hiddenOutputEntry?.hiddenSubagentKeys]
  );
  // Pins the line the click came from before the rows rebuild around it, so a
  // Hide keeps that line where it was in the viewport. The row (or the stub it
  // turns into: see `preserveTargetForRenderedRows`) is the anchor. A pane
  // following the bottom keeps following it instead.
  const handleSubagentHiddenChange = useCallback(
    (groupKeys: readonly string[], hidden: boolean, rowKey: string) => {
      const scrollElement = outputRef.current;
      if (scrollElement && !autoscrollEnabled.current) {
        // Showing from a stub removes the stub; its first row replaces it.
        const anchorKey = hidden
          ? rowKey
          : (firstHiddenRowKeyOf(rowKey) ?? rowKey);
        const clicked = findRenderedRowElementByKey(scrollElement, rowKey);
        if (clicked) {
          settleGlide();
          setCurrentScrollTarget(
            {
              kind: "row",
              rowKey: anchorKey,
              viewportOffsetPx:
                clicked.getBoundingClientRect().top -
                scrollElement.getBoundingClientRect().top,
            },
            "subagent-visibility"
          );
        }
      }
      setHiddenSubagents(outputFilterAddressKey, groupKeys, hidden);
    },
    [
      outputFilterAddressKey,
      setCurrentScrollTarget,
      setHiddenSubagents,
      settleGlide,
    ]
  );
  const handleChildOutputToggle = useCallback(
    (childKey: string) =>
      toggleHiddenChildOutput(outputFilterAddressKey, childKey),
    [outputFilterAddressKey, toggleHiddenChildOutput]
  );
  const handleMinimapStepToggle = useCallback(
    (step: MinimapStep) => {
      toggleHiddenOutputTarget(outputFilterAddressKey, step.key);
    },
    [outputFilterAddressKey, toggleHiddenOutputTarget]
  );
  const handleMinimapStepSolo = useCallback(
    (step: MinimapStep) => {
      soloOutputTargets(
        outputFilterAddressKey,
        [step.key],
        minimapSteps.map((minimapStep) => minimapStep.key)
      );
    },
    [minimapSteps, outputFilterAddressKey, soloOutputTargets]
  );
  // The kind filter is a setting, so it counts toward the badge on a run that
  // was just opened. Clearing writes `[]` to it and clears every address
  // dimension too.
  const {
    hiddenEventKinds,
    toggle: toggleEventKind,
    clearAll: clearAllOutputFilters,
  } = useOutputEventKindFilter();
  const outputFilterEntry = getOutputFilterEntry(
    outputFilters,
    outputFilterAddressKey
  );
  const activeFilterDimensions = countActiveOutputFilterDimensions(
    outputFilterEntry,
    hiddenEventKinds.length
  );
  const hiddenStepAndAttemptCount =
    outputFilterEntry.hiddenTargetKeys.length +
    outputFilterEntry.hiddenAttemptKeys.length;
  // The badge counts each hidden step and attempt, not one for all of them.
  const activeFilterCount =
    activeFilterDimensions + Math.max(hiddenStepAndAttemptCount - 1, 0);
  const handleClearOutputFilters = useCallback(() => {
    clearAllOutputFilters(outputFilterAddressKey);
  }, [clearAllOutputFilters, outputFilterAddressKey]);
  const [isFilterDrawerOpen, setIsFilterDrawerOpen] = useState(false);
  const handleToggleFilterDrawer = useCallback(() => {
    setIsFilterDrawerOpen((open) => !open);
  }, []);
  const childRunRows = useUiStore((s) => s.childRunRows);
  // The drawer belongs to the Output tab: on the Terminal tab it stays closed
  // behind the terminal, and its open state returns with the tab.
  const showFilterDrawer =
    isFilterDrawerOpen &&
    !outputCollapsed &&
    activeOutputTab === OUTPUT_TABS.OUTPUT;
  // The drawer slides down to open and back up to close, so it stays
  // mounted (with its facets) until its exit animation ends.
  const filterDrawerPresence = usePresence(
    showFilterDrawer,
    SLIDE_DOWN_PANEL_EXIT_DURATION_MS
  );
  const filterFacets = useOutputFilterFacets(
    allMessages,
    steps,
    childRunRows,
    filterDrawerPresence.rendered
  );
  const handleCloseFilterDrawer = useCallback(() => {
    setIsFilterDrawerOpen(false);
    sectionRef.current
      ?.querySelector<HTMLElement>("[data-output-filter-trigger]")
      ?.focus();
  }, []);
  const filterDrawerSteps = useMemo(
    () =>
      minimapSteps.map((step) => {
        const attempts = attemptsByTarget.get(step.key) ?? [];
        const filterAttempts = attempts.map((attempt) => ({
          key: attempt.key,
          label: attempt.label,
          hidden:
            step.hidden ||
            (hiddenOutputEntry?.hiddenAttemptKeys.includes(attempt.key) ??
              false),
        }));
        return {
          key: step.key,
          label: step.label,
          hidden:
            step.hidden ||
            (filterAttempts.length > 0 &&
              filterAttempts.every((attempt) => attempt.hidden)),
          attempts: filterAttempts,
        };
      }),
    [attemptsByTarget, hiddenOutputEntry?.hiddenAttemptKeys, minimapSteps]
  );
  // A subagent's spawn card is the row whose `spawnGroups` names its group.
  const scrollToSubagentCard = useCallback(
    (groupKey: string): boolean => {
      const card = rows.find(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
          row.spawnGroups?.some((group) => group.groupKey === groupKey)
      );
      if (!card) return false;
      settleGlide();
      setCurrentScrollTarget(
        { kind: "row", rowKey: card.key, viewportOffsetPx: 0 },
        "subagent-visibility"
      );
      return true;
    },
    [rows, setCurrentScrollTarget, settleGlide]
  );
  // A card that is not rendered is hidden by its step or by an ancestor
  // subagent (a card is never filtered by kind or scope).
  const revealSubagentCard = useCallback(
    (groupKey: string): boolean => {
      if (scrollToSubagentCard(groupKey)) return false;
      const subagent = filterFacets.subagents.find(
        (item) => item.groupKey === groupKey
      );
      if (!subagent) return false;
      const ui = useUiStore.getState();
      const entry = getOutputFilterEntry(
        ui.outputFilters,
        outputFilterAddressKey
      );
      // Narrowest change first: a hidden step or attempt holds its rows, so
      // show the card's attempt and look again once its rows exist.
      const reveal = findOutputReveal(
        outputFilterAddressKey,
        entry,
        subagent.targetKey,
        subagent.attemptKey,
        attemptsByTarget.get(subagent.targetKey)
      );
      if (reveal) {
        reveal();
        return true;
      }
      // A card folded into a collapsed stub opens only that stub; the
      // subagent's hide stays.
      const stubKey = findCollapsedRunHoldingRow(
        rows,
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
          row.spawnGroups?.some((group) => group.groupKey === groupKey) === true
      );
      if (stubKey) {
        ui.toggleExpandedHiddenRun(outputFilterAddressKey, stubKey);
        return true;
      }
      const hiddenAncestors = subagentAncestorKeys(
        filterFacets.subagents,
        subagent
      ).filter((key) => entry.hiddenSubagentKeys.includes(key));
      // Nothing to un-hide: the card stays where it is.
      if (hiddenAncestors.length === 0) return false;
      ui.setHiddenSubagents(outputFilterAddressKey, hiddenAncestors, false);
      return true;
    },
    [
      attemptsByTarget,
      filterFacets.subagents,
      outputFilterAddressKey,
      rows,
      scrollToSubagentCard,
    ]
  );
  const handleScrollToSubagent = useRevealThenScroll(rows, revealSubagentCard);

  // One pass of going to a bookmark: scroll to its row, or show the one thing
  // hiding it and ask to run again.
  const revealBookmark = useCallback(
    (bookmarkId: string): boolean => {
      const placement = bookmarkPlacements.find(
        ({ bookmark }) => bookmark.id === bookmarkId
      );
      if (!placement) return false;
      const { rowKey, stubKey, hiddenStep } = placement;
      const ui = useUiStore.getState();
      if (stubKey !== undefined) {
        ui.toggleExpandedHiddenRun(outputFilterAddressKey, stubKey);
        return true;
      }
      if (hiddenStep) {
        const reveal = findOutputReveal(
          outputFilterAddressKey,
          getOutputFilterEntry(ui.outputFilters, outputFilterAddressKey),
          hiddenStep.targetKey,
          hiddenStep.attemptKey,
          attemptsByTarget.get(hiddenStep.targetKey)
        );
        reveal?.();
        return reveal !== undefined;
      }
      const rowIndex = rows.findIndex((row) => row.key === rowKey);
      if (rowIndex < 0) return false;
      settleGlide();
      navigationController.scrollToRowIndex(rowIndex, {
        topInsetPx: getOutputPinnedTopPx({
          scrollElement: outputRef.current,
          rows,
          rowIndex,
          rowSizesByKey: rowLayout.rowSizesByKey,
          isStepHeaderPinned: stepHeaderPinned,
          outputFontSize,
        }),
      });
      return false;
    },
    [
      attemptsByTarget,
      bookmarkPlacements,
      navigationController,
      outputFilterAddressKey,
      outputFontSize,
      rowLayout,
      rows,
      settleGlide,
      stepHeaderPinned,
    ]
  );
  const goToBookmark = useRevealThenScroll(rows, revealBookmark);
  const handleMinimapBookmarkClick = useCallback(
    (bookmarkId: string) => {
      // Stop following live output before anything rebuilds the rows.
      autoscrollEnabled.current = false;
      goToBookmark(bookmarkId);
    },
    [goToBookmark]
  );

  const hideOutputEvent = useUiStore((s) => s.hideOutputEvent);
  const outputEventActions = useMemo(
    () => ({
      hideEvent: (eventKey: string) =>
        hideOutputEvent(outputFilterAddressKey, eventKey),
      toggleStub: handleFilteredRunToggle,
      toggleEventKind,
    }),
    [
      handleFilteredRunToggle,
      hideOutputEvent,
      outputFilterAddressKey,
      toggleEventKind,
    ]
  );
  const { openContextMenu, outputContextMenuPortal } = useOutputContextMenu({
    hiddenEventKinds,
    eventActions: outputEventActions,
    bookmarks: outputBookmarks,
    filters: outputContentFilters,
    hiddenAttemptKeys:
      hiddenOutputEntry?.hiddenAttemptKeys ?? EMPTY_HIDDEN_ATTEMPT_KEYS,
    attemptKeyOf,
    anchorScrollFractions: stepScrollFractions,
    allMessages,
    hiddenTargetKeys:
      hiddenOutputEntry?.hiddenTargetKeys ?? EMPTY_HIDDEN_TARGET_KEYS,
    stepScrollFractions,
    lastCliIndexPerStep,
    rows,
    steps,
    finalStep,
    onOpenFind: handleOpenFind,
  });

  const handleOutputLongPress = useCallback(
    (x: number, y: number) => {
      if (outputRef.current) openContextMenu(x, y, outputRef.current);
    },
    [openContextMenu]
  );
  const outputLongPressHandlers = useLongPress(handleOutputLongPress);
  const handleOutputTouchStart = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      handleTouchStart(event);
      outputLongPressHandlers.onTouchStart(event);
    },
    [handleTouchStart, outputLongPressHandlers]
  );
  const handleOutputTouchMove = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      handleTouchMove(event);
      outputLongPressHandlers.onTouchMove(event);
    },
    [handleTouchMove, outputLongPressHandlers]
  );
  const handleOutputTouchEnd = useCallback(
    (_event: React.TouchEvent<HTMLDivElement>) => {
      handleTouchEnd();
      outputLongPressHandlers.onTouchEnd();
    },
    [handleTouchEnd, outputLongPressHandlers]
  );
  const handleOutputTouchCancel = useCallback(
    (_event: React.TouchEvent<HTMLDivElement>) => {
      handleTouchEnd();
      outputLongPressHandlers.onTouchCancel();
    },
    [handleTouchEnd, outputLongPressHandlers]
  );

  const handleBackToLive = useCallback(() => {
    useWorkflowStore.getState().clearHistoryOutputs();
    useUiStore.getState().clearHistoryView();
  }, []);

  const handleMinimapStepClick = useCallback(
    (step: MinimapStep) => {
      navigationController.scrollToTarget(
        { kind: step.kind, index: step.stepIndex },
        { behavior: "smooth", align: "start" }
      );
    },
    [navigationController]
  );

  const handleToggleOutputCollapse = useCallback(() => {
    suppressOutputLayoutWorkRef.current = !outputCollapsed;
    triggerPanelAnimation();
    toggleOutputCollapse();
  }, [outputCollapsed, toggleOutputCollapse]);
  // Alt+O goes through the same toggle so a collapse suppresses the layout
  // bookkeeping above; the other panel shortcuts live in useAppPanelShortcuts.
  usePanelShortcuts({
    [PANEL_SHORTCUT_TARGETS.OUTPUT]: handleToggleOutputCollapse,
  });
  const expandTap = useTouchTap(handleToggleOutputCollapse);

  const focusModeOpen = useUiStore((s) => s.focusModeOpen);
  const toggleFocusMode = useUiStore((s) => s.toggleFocusMode);

  const handleSelectOutputTab = useCallback(() => {
    setActiveOutputTab(terminalWorkflowId, OUTPUT_TABS.OUTPUT);
  }, [setActiveOutputTab, terminalWorkflowId]);

  const handleSpawnTerminal = useCallback(() => {
    getVsCodeApi()?.postMessage({
      type: MESSAGE_TYPES.TERMINAL_SPAWN_SHELL,
      workflowId: terminalWorkflowId,
    });
  }, [terminalWorkflowId]);

  const handleSelectTerminalTab = useCallback(() => {
    setActiveOutputTab(terminalWorkflowId, OUTPUT_TABS.TERMINAL);
    if (terminalSessions.length === 0) {
      handleSpawnTerminal();
    }
  }, [
    handleSpawnTerminal,
    setActiveOutputTab,
    terminalSessions.length,
    terminalWorkflowId,
  ]);

  const terminalCanCloseActiveSession =
    activeTerminalSession !== null &&
    !isTerminalSessionInUseByActiveStep(
      activeTerminalSession,
      activeStepIndices
    );

  useEffect(() => {
    WebviewLog.trace(
      `[OutputSection] terminal pane wf=${terminalWorkflowId.slice(0, 8)} activeTab=${activeOutputTab} ` +
        `outputCollapsed=${outputCollapsed} terminalSessions=${terminalSessions.length} ` +
        `activeSession=${activeTerminalSessionId?.slice(0, 8) ?? "none"} terminalActive=${terminalSessionActive}`
    );
  }, [
    activeOutputTab,
    activeTerminalSessionId,
    outputCollapsed,
    terminalSessionActive,
    terminalSessions.length,
    terminalWorkflowId,
  ]);

  const handleCloseActiveTerminalSession = useCallback(() => {
    if (!activeTerminalSession) return;

    const vscode = getVsCodeApi();
    if (activeTerminalSession.kind === SESSION_KINDS.SHELL) {
      vscode?.postMessage({
        type: MESSAGE_TYPES.TERMINAL_CLOSE_SHELL,
        workflowId: terminalWorkflowId,
        sessionId: activeTerminalSession.id,
      });
    } else {
      vscode?.postMessage({
        type: MESSAGE_TYPES.TERMINAL_CLOSE_AI_CLI,
        workflowId: terminalWorkflowId,
        sessionId: activeTerminalSession.id,
      });
    }

    terminalRegistry.clearSession(terminalWorkflowId, activeTerminalSession.id);
    useTerminalStore
      .getState()
      .removeSession(terminalWorkflowId, activeTerminalSession.id);

    const remaining =
      useTerminalStore.getState().sessions[terminalWorkflowId] ?? [];
    if (remaining.length === 0) {
      setActiveOutputTab(terminalWorkflowId, OUTPUT_TABS.OUTPUT);
    }
  }, [activeTerminalSession, setActiveOutputTab, terminalWorkflowId]);

  const handleFindQueryChange = useCallback(
    (query: string) => {
      runSearch(query);
    },
    [runSearch]
  );

  const handleFindCaseSensitiveToggle = useCallback(() => {
    setFindState((previous) => ({
      ...previous,
      caseSensitive: !previous.caseSensitive,
    }));
  }, [setFindState]);

  const findBar = (
    <OutputFindBar
      state={findState}
      drawerPlacement={
        showFilterDrawer
          ? isHeaderNarrow
            ? FIND_BAR_DRAWER_PLACEMENTS.OVER
            : FIND_BAR_DRAWER_PLACEMENTS.BESIDE
          : undefined
      }
      hasActiveFilters={activeFilterCount > 0}
      onClearFilters={handleClearOutputFilters}
      onQueryChange={handleFindQueryChange}
      onNavigate={navigateFind}
      onToggleCaseSensitive={handleFindCaseSensitiveToggle}
      onClose={closeFind}
      onKeyDown={handleFindKeyDown}
    />
  );

  const collapsedExpandButton = (
    <button
      type="button"
      ref={mergedHeaderRef}
      className="cy-panel-bar"
      {...expandTap}
      aria-label="Expand output"
      title={withPanelShortcutHint(
        "Expand output",
        PANEL_SHORTCUT_TARGETS.OUTPUT
      )}
    >
      <Icon name="chevron-right" />
      <Icon name="output" />
      <span className="text-xs font-semibold uppercase tracking-wide">
        Output
      </span>
      <span className="text-xs text-description-fg mx-1">/</span>
      <Icon name="terminal" />
      <span className="text-xs font-semibold uppercase tracking-wide">
        Terminal
      </span>
    </button>
  );

  // In focus mode the collapsed bar keeps the exit control, so collapsing the
  // output never leaves Escape as the only way back.
  const collapsedHeader = focusModeOpen ? (
    <div className="flex shrink-0 items-stretch border-b border-panel-border bg-sidebar-bg">
      <div className="min-w-0 flex-1 [&>.cy-panel-bar]:border-b-0">
        {collapsedExpandButton}
      </div>
      <div className="flex items-center pr-2">
        <FocusModeButton isFocusMode onToggle={toggleFocusMode} />
      </div>
    </div>
  ) : (
    collapsedExpandButton
  );

  if (outputCollapsed && editorCollapsed) {
    return collapsedHeader;
  }

  return (
    <section
      ref={sectionRef}
      id="output-section"
      aria-label="Output"
      className="bg-editor-bg flex flex-col overflow-hidden min-h-0 flex-1 h-full"
    >
      {/* Section Header */}
      {outputCollapsed ? (
        collapsedHeader
      ) : (
        <OutputSectionHeader
          activeOutputTab={activeOutputTab}
          activeTerminalSession={activeTerminalSession}
          anyDiffCollapsed={anyDiffCollapsed}
          hasOutput={hasOutput}
          activeFilterCount={activeFilterCount}
          isFilterDrawerOpen={isFilterDrawerOpen}
          isFindOpen={findState.isOpen}
          isExecutionActive={isExecutionActive}
          isFocusMode={focusModeOpen}
          isHeaderNarrow={isHeaderNarrow}
          isHeaderVeryNarrow={isHeaderVeryNarrow}
          isHeaderMinimal={isHeaderMinimal}
          isTerminalCompact={isTerminalCompact}
          refCallback={mergedHeaderRef}
          showTerminalTab={showTerminalTab}
          terminalCanCloseActiveSession={terminalCanCloseActiveSession}
          terminalExecutionRunLabel={terminalExecutionRunLabel}
          terminalFontSize={terminalFontSize}
          terminalSessionActive={terminalSessionActive}
          useCompactLabels={useCompactOutputHeaderLabels}
          workflowChangeSummary={workflowChangeSummary}
          onCollapseAllDiffs={collapseAllDiffs}
          onExpandAllDiffs={expandAllDiffs}
          onExport={outputExport.openModal}
          onReadLastResponse={announceLastResponse}
          onToggleFind={handleToggleFind}
          onToggleFilterDrawer={handleToggleFilterDrawer}
          onNewTerminal={handleSpawnTerminal}
          onOutputFontSizeChange={setOutputFontSize}
          onSelectOutputTab={handleSelectOutputTab}
          onSelectTerminalTab={handleSelectTerminalTab}
          onTerminalFontSizeChange={setTerminalFontSize}
          onTerminalSessionClose={handleCloseActiveTerminalSession}
          onToggleFocusMode={toggleFocusMode}
          onToggleCollapse={handleToggleOutputCollapse}
          onWorkflowView={handleWorkflowView}
          outputFontSize={outputFontSize}
        />
      )}

      {/* Output Content: keep both panes mounted so tab switches preserve DOM-heavy output.
          Both panes are absolutely positioned to fill this wrapper so the inactive pane
          stays at its real size (visibility:hidden) instead of collapsing to 0×0 (display:none),
          which would break xterm's column fit and force a manual resize on tab switch. */}
      <div className="relative flex-row min-h-0 flex-1 flex">
        <div
          aria-hidden={
            activeOutputTab !== OUTPUT_TABS.TERMINAL || outputCollapsed
          }
          className={`absolute inset-0 flex flex-row min-h-0 ${
            !outputCollapsed && activeOutputTab === OUTPUT_TABS.TERMINAL
              ? ""
              : "invisible pointer-events-none"
          }`}
        >
          <TerminalView workflowId={terminalWorkflowId} />
        </div>
        {filterDrawerPresence.rendered && (
          <OutputFilterDrawer
            closing={filterDrawerPresence.closing}
            onAnimationEnd={filterDrawerPresence.onAnimationEnd}
            addressKey={outputFilterAddressKey}
            facets={filterFacets}
            steps={filterDrawerSteps}
            contentRowCount={contentRowCount}
            visibleContentRowCount={visibleContentRowCount}
            isNarrow={isHeaderNarrow}
            onClose={handleCloseFilterDrawer}
            onScrollToSubagent={handleScrollToSubagent}
          />
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <OutputTogglePinContext.Provider value={pinOutputToggle}>
            <OutputPane
              activeOutputTab={activeOutputTab}
              activeMatch={activeMatch}
              bashExpansionState={bashExpansionState}
              contentHeight={rowLayout.totalSize}
              findBar={findBar}
              findDecorations={rowDecorations}
              findQuery={findState.isOpen ? findState.query : undefined}
              findCaseSensitive={findState.caseSensitive}
              atomicContextReferences={atomicContextReferences}
              hasOutput={hasOutput}
              isExecutionActive={isExecutionActive}
              isNavigationTargetVirtualized={isNavigationTargetVirtualized}
              isOutputCollapsed={outputCollapsed}
              isOutputScrollSeeking={isOutputScrollSeeking}
              isOutputVirtualized={isOutputVirtualized}
              minimapSteps={minimapSteps}
              minimapBookmarks={minimapBookmarks}
              onMinimapBookmarkClick={handleMinimapBookmarkClick}
              nonVirtualRows={nonVirtualRows}
              nonVirtualSpacerHeight={nonVirtualSpacerHeight}
              outputRef={mergedOutputRef}
              scrollContainerRef={outputRef}
              renderedScrollSeekIndices={renderedScrollSeekIndices}
              selectionHeldRange={selectionHeldRange}
              rows={rows}
              bookmarksByRowKey={outputBookmarks.byRowKey}
              showVirtualizationOverlay={showVirtualizationOverlay}
              virtualRows={virtualRows}
              virtualizedTotalSize={rowVirtualizer.getTotalSize()}
              measureRowElement={measureRowElement}
              measureStaticRowElement={measureStaticRowElement}
              runBanner={displayedRunBanner}
              workspaceWorktreeOwnership={
                workspaceWorktreeOwnership ?? undefined
              }
              isRunBannerPinned={runBannerPinned}
              onToggleRunBannerPinned={toggleRunBannerPinned}
              isStepHeaderPinned={stepHeaderPinned}
              rowStarts={rowLayout.rowStartsByIndex}
              showBackToLive={isViewingHistory && isExecutionActive}
              onBackToLive={handleBackToLive}
              onBashExpansionChange={handleBashExpansionChange}
              onScriptVerdictExpansionChange={
                handleScriptVerdictExpansionChange
              }
              onScriptOutputExpansionChange={handleScriptOutputExpansionChange}
              onFilteredRunToggle={handleFilteredRunToggle}
              hiddenSubagentKeys={hiddenSubagentKeys}
              onSubagentHiddenChange={handleSubagentHiddenChange}
              onChildOutputToggle={handleChildOutputToggle}
              onContextMenuOpen={openContextMenu}
              onDiffCollapsedChange={handleDiffCollapsedChange}
              onDiffGapExpand={handleDiffGapExpandWithScrollPin}
              onFileUndo={handleFileUndo}
              hiddenActivityKeys={hiddenActivityKeys}
              onMinimapStepClick={handleMinimapStepClick}
              onMinimapStepToggle={handleMinimapStepToggle}
              onMinimapStepSolo={handleMinimapStepSolo}
              onOutputProfilerRender={handleOutputProfilerRender}
              onPromptView={handlePromptView}
              onScroll={handleScroll}
              onToolCallExpansionChange={handleToolCallExpansionChange}
              onTouchCancel={handleOutputTouchCancel}
              onTouchEnd={handleOutputTouchEnd}
              onTouchMove={handleOutputTouchMove}
              onTouchStart={handleOutputTouchStart}
              onUserInputCapture={settleGlide}
              onWheel={handleWheel}
            />
          </OutputTogglePinContext.Provider>
        </div>
      </div>

      <OutputUndoDialogs
        minimapDialogState={minimapDialogState}
        workflowDialogState={workflowDialogState}
        undoBlockedReason={undoBlockedReason}
        onCloseMinimapDialog={closeMinimapDialog}
        onCloseWorkflowDialog={closeWorkflowDialog}
      />

      <ChildRunChangesDialog undoBlockedReason={undoBlockedReason} />

      {/* Output tab right-click context menu */}
      {outputContextMenuPortal}
      <RenameOutputBookmarkDialog />

      {/* Export options modal — used by both VS Code and hosted web server */}
      {outputExport.modalOpen && (
        <ExportOutputModal
          hasOutputFilters={outputExport.hasOutputFilters}
          applyOutputFilters={outputExport.applyOutputFilters}
          onApplyOutputFiltersChange={outputExport.setApplyOutputFilters}
          includeCommand={outputExport.includeCommand}
          includeMetadata={outputExport.includeMetadata}
          isStandaloneMode={outputExport.isStandaloneMode}
          stepRange={outputExport.stepRange}
          stepRangeError={outputExport.stepRangeError}
          totalCliSteps={outputExport.totalCliSteps}
          onClose={outputExport.closeModal}
          onConfirm={outputExport.confirmExport}
          onCopy={outputExport.copyExport}
          onIncludeCommandChange={outputExport.setIncludeCommand}
          onIncludeMetadataChange={outputExport.setIncludeMetadata}
          onStepRangeChange={outputExport.updateStepRange}
        />
      )}
    </section>
  );
};

OutputSectionInner.displayName = "OutputSection";

export const OutputSection = React.memo(OutputSectionInner);
