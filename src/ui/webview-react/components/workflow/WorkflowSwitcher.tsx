import React, {
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
} from "react";
import { useWorkflowStore } from "../../store/workflowStore";
import { useUiStore, type RecentWorkflow } from "../../store/uiStore";
import { useEditorStore } from "../../store/editorStore";
import {
  effectiveWorktreeSelection,
  useSettingsStore,
} from "../../store/settingsStore";
import { useTerminalStore } from "../../store/terminalStore";
import { useVsCodeApi } from "../../hooks/useVsCodeApi";
import { useWorkflowDisplayName } from "@hooks/useWorkflowDisplayName";
import { useIsViewedRunUnstarted } from "@hooks/useIsViewedRunUnstarted";
import { useDrawerTransition } from "@hooks/useDrawerTransition";
import { sendMessage } from "@messaging/sendMessage";
import {
  MESSAGE_TYPES,
  EXECUTION_STATES,
  TERMINAL_SESSION_STATUS,
  type ExecutionState,
  type WorkflowSummary,
} from "../../types/messages";
import {
  KEYBOARD_KEYS,
  DEFAULT_WORKFLOW_NAME,
  WORKFLOW_DROPDOWN_VIEWS,
  WORKFLOW_ROW_KINDS,
  WORKFLOW_ROW_TIERS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  WORKFLOW_DELETE_SCOPES,
  INLINE_PROJECTION_UI_TEXT,
  RUN_SUMMARY_CACHE_STATUSES,
} from "@root/types/DashboardConstants";
import { WorkflowList, type UnifiedWorkflowRow } from "./WorkflowList";
import { RunPanel } from "./RunPanel";
import { SchedulePanel } from "./SchedulePanel";
import { WORKTREE_MODE_OPTIONS_META } from "@root/types/SchemaUiMetadata";
import {
  WORKTREE_MODE_SELECTIONS,
  WORKTREE_MODES,
} from "@root/types/DashboardConstants";
import { RunIdentityBadge } from "./RunIdentityBadge";
import type { RunPanelRow } from "./RunSummaryRow";
import { useRunSummaryCacheStore } from "../../store/runSummaryCacheStore";
import {
  areWorkflowAddressesEqual,
  workflowRunAddress,
} from "@utils/viewAddress";
import {
  useIsPauseRequested,
  usePauseRequestStore,
} from "@store/pauseRequestStore";
import { navigateToWorkflowAddress } from "../../utils/runNavigation";
import {
  useRunIdentitySegment,
  type RunPanelTarget,
} from "@hooks/useRunIdentitySegment";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import { openTestRunAsFrame } from "@utils/inlineTestRunNavigation";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { withoutFoldedChildRuns } from "@utils/runningWorkflowRows";
import { testRunCrumbLabel } from "@root/utils/TestRunLabels";
import { postWorkflowDefinitionMutation } from "../../utils/workflowMutation";
import { inlineRootLabel } from "@utils/inlineUndoStash";
import { startNewBlankWorkflow } from "../../utils/newWorkflow";
import type {
  WorkflowKey,
  RunRef,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import { assertNever } from "@root/types/CtrlYokeTypes";
import {
  DateRangeFilterControls,
  LiveDot,
  MultiCheckboxDropdown,
} from "../shared";
import { ConfirmDeleteOperationModal } from "../shared/ConfirmDeleteOperationModal";
import {
  applyPauseRequest,
  isWorkflowActive,
  isWorkflowRunning,
} from "../../utils/status";
import { ExecutionStateBadge } from "../shared/ExecutionStateBadge";
import { useElementNarrow, useElementTier } from "../../hooks/useElementNarrow";
import { useIsMobile } from "@hooks/useMediaQuery";
import { getContextMenuOpener, useLongPress } from "@hooks/useLongPress";
import {
  useWorkflowContextMenu,
  type WorkflowContextMenuTarget,
} from "@hooks/useWorkflowContextMenu";
import { WebviewLog } from "@utils/logger";
import {
  formatWorkflowCountBadge,
  resolveWorkflowRowTier,
  WORKFLOW_DROPDOWN_TARGET_WIDTH,
  WORKFLOW_STATUS_BUTTON_SIZES,
  type WorkflowRowTier,
  ALL_WORKFLOW_SCHEDULE_FILTERS,
  WORKFLOW_SCHEDULE_FILTER_OPTIONS,
  WORKFLOW_SCHEDULE_FILTER_VALUES,
  WORKFLOW_SCHEDULE_LABELS,
} from "../../constants";
import {
  ALL_WORKFLOW_HARNESSES,
  ALL_WORKFLOW_STATES,
  DEFAULT_DATE_RANGE_FILTER,
  getDateEndMs,
  getDateStartMs,
  WORKFLOW_HARNESS_OPTIONS,
  WORKFLOW_STATE_OPTIONS,
  type DateRangeFilter,
} from "../../utils/dateRangeFilter";
import { formatMultiFilterLabel } from "../../utils/filterLabels";
import { Icon } from "../shared/Icon";
import { getWorkflowNameFromPath } from "@utils/workflowDisplayName";
import { upcomingScheduleRunAt } from "@utils/workflowScheduleDisplay";

interface WorkflowSwitcherProps {
  className?: string;
}

/** Whether two run panels list the same runs: one lineage's, or one inline workflow's Test runs. */
function isSameRunPanel(a: RunPanelTarget | null, b: RunPanelTarget): boolean {
  if (!a) return false;
  if (a.testRuns || b.testRuns) {
    return (
      !!a.testRuns &&
      !!b.testRuns &&
      workflowViewAddressKey(a.testRuns.address) ===
        workflowViewAddressKey(b.testRuns.address)
    );
  }
  return a.workflowKey === b.workflowKey;
}

const WORKFLOW_ROW_SELECTOR =
  ".running-workflow-item, .workflow-menu-item:not([data-nested]), .run-panel-row";
const WORKFLOW_ROW_WIDTH_CSS_VAR = "--workflow-row-usable-width";

interface PendingDelete {
  address: WorkflowViewAddress;
  scope: WorkflowContextMenuTarget["scope"];
}

const RECENTLY_DELETED_DETAIL =
  "It moves to Recently deleted, where you can restore it from Settings → General → Run History.";

function roundMetric(value: number): number {
  return Math.round(value * 10) / 10;
}

function sortRecentWorkflows(workflows: RecentWorkflow[]): RecentWorkflow[] {
  return [...workflows].sort((a, b) => {
    if ((a.isFavorite ?? false) !== (b.isFavorite ?? false)) {
      return (a.isFavorite ?? false) ? -1 : 1;
    }

    return (b.lastModifiedAt ?? 0) - (a.lastModifiedAt ?? 0);
  });
}

/**
 * WorkflowSwitcher - Split button showing current workflow name with dropdown
 *
 * Features:
 * - Displays current workflow name and execution state
 * - Click main button to edit workflow name inline
 * - Dropdown shows recent workflows
 */
export const WorkflowSwitcher: React.FC<WorkflowSwitcherProps> = ({
  className = "",
}) => {
  const vscode = useVsCodeApi();
  const fileName = useWorkflowStore((s) => s.fileName);
  const workflowName = useWorkflowStore((s) => s.workflowName);
  const executionState = useWorkflowStore((s) => s.executionState);
  const currentStep = useWorkflowStore((s) => s.currentStep);
  const totalSteps = useWorkflowStore((s) => s.totalSteps);
  const loadedWorkflows = useUiStore((s) => s.loadedWorkflows);
  const observedRunningWorkflowIds = useUiStore(
    (s) => s.observedRunningWorkflowIds
  );
  const activeWorkflowId = useUiStore((s) => s.activeWorkflowId);
  const activeWorkflowWorkingFilePath = useUiStore(
    (s) => s.activeWorkflowWorkingFilePath
  );
  const displayedViewAddress = useUiStore((s) => s.displayedViewAddress);
  // The header badge mirrors the Pause control's optimistic PAUSING state.
  const displayedRunPauseRequested = useIsPauseRequested(
    displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
      ? displayedViewAddress
      : null
  );
  const displayedRunDirectory = useUiStore((s) => s.displayedRunDirectory);
  const pendingRunViewSwitch = useUiStore((s) => s.pendingRunViewSwitch);
  const recentWorkflows = useUiStore((s) => s.recentWorkflows);
  const recentWorkflowsLoaded = useUiStore((s) => s.recentWorkflowsLoaded);
  const setRecentWorkflows = useUiStore((s) => s.setRecentWorkflows);
  const openDuplicateWorkflowDialog = useUiStore(
    (s) => s.openDuplicateWorkflowDialog
  );
  const setActiveWorkflowWorkingFilePath = useUiStore(
    (s) => s.setActiveWorkflowWorkingFilePath
  );
  const runSummaries = useUiStore((s) => s.runSummaries);
  const executionRunRef = useUiStore((s) => s.executionRunRef);
  const isViewingHistory = useUiStore((s) => s.isViewingHistory);
  const closeFullscreenDrawers = useUiStore((s) => s.closeFullscreenDrawers);
  const globalSettings = useSettingsStore((s) => s.globalSettings);
  const workflowProperties = useSettingsStore((s) => s.workflowProperties);
  const inheritedProperties = useSettingsStore(
    (s) => s.inheritedWorkflowProperties
  );
  const containingPresets = useSettingsStore(
    (s) => s.containingWorktreePresets
  );
  const effectiveWorktree = useMemo(() => {
    const { effective } = effectiveWorktreeSelection({
      workflowProperties,
      globalSettings,
      inheritedWorkflowProperties: inheritedProperties,
      containingWorktreePresets: containingPresets,
    });
    // No indicator for the parent's checkout or a dangling reference.
    return effective === WORKTREE_MODE_SELECTIONS.INHERIT ||
      effective === undefined
      ? false
      : effective;
  }, [
    containingPresets,
    globalSettings,
    inheritedProperties,
    workflowProperties,
  ]);
  const worktreeIndicator = useMemo(() => {
    if (effectiveWorktree === false) {
      return undefined;
    }
    const modeLabel =
      WORKTREE_MODE_OPTIONS_META[effectiveWorktree.mode]?.label ??
      effectiveWorktree.mode;
    const branch =
      "branch" in effectiveWorktree && effectiveWorktree.branch?.trim();
    const directory =
      effectiveWorktree.mode === WORKTREE_MODES.NAMED
        ? effectiveWorktree.directory?.trim()
        : undefined;
    return {
      title: `${modeLabel} worktree${directory ? `: ${directory} → ${branch || "branch-derived"}` : branch ? `: ${branch}` : ""}`,
    };
  }, [effectiveWorktree]);
  // Global set of workflows with a running PTY, broadcast by the extension. This
  // is complete for every workflow on every client (including hosted browser
  // tabs) — unlike the per-workflow `sessions` map, which a client only hydrates
  // for the workflow it is actively viewing. Using it here is what keeps the
  // dropdown terminal icon visible for non-viewed workflows and across switches.
  const activeTerminalWorkflows = useTerminalStore(
    (s) => s.activeTerminalWorkflows
  );
  const terminalSessions = useTerminalStore((s) => s.sessions);
  const activeTerminalWorkflowIds = useMemo(
    () => new Set(activeTerminalWorkflows.map((w) => w.workflowId)),
    [activeTerminalWorkflows]
  );
  const activeTerminalRunAddresses = useMemo(
    () =>
      new Set(
        activeTerminalWorkflows.map((w) => `${w.workflowKey}:${w.runRef}`)
      ),
    [activeTerminalWorkflows]
  );

  const workflowHasActiveTerminal = useCallback(
    (workflowId: string | null | undefined) =>
      !!workflowId && activeTerminalWorkflowIds.has(workflowId),
    [activeTerminalWorkflowIds]
  );
  const currentWorkflowHasActiveTerminal =
    workflowHasActiveTerminal(activeWorkflowId) ||
    (activeWorkflowId
      ? (terminalSessions[activeWorkflowId] ?? []).some(
          (session) => session.status === TERMINAL_SESSION_STATUS.RUNNING
        )
      : false);

  const syntheticActiveWorkflow = useMemo(
    (): WorkflowSummary | null =>
      activeWorkflowId &&
      isWorkflowActive(executionState) &&
      !loadedWorkflows.some((w) => w.id === activeWorkflowId)
        ? {
            id: activeWorkflowId,
            // Sourced from the client's own displayed address — this
            // component's active workflow and displayed address are always
            // the same lineage. Without a real workflowKey here, the
            // dropdown's "hide the recent row already represented by a
            // running row" exclusion (keyed on workflowKey) can't recognize
            // this placeholder, so a stale recent row for the same lineage
            // lingers alongside it until the real WORKFLOW_ADDED broadcast
            // replaces this placeholder.
            workflowKey: displayedViewAddress?.workflowKey,
            runRef:
              displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
                ? displayedViewAddress.runRef
                : undefined,
            workflowName:
              workflowName ||
              (fileName
                ? getWorkflowNameFromPath(fileName)
                : DEFAULT_WORKFLOW_NAME),
            filePath: activeWorkflowWorkingFilePath ?? fileName ?? "",
            workingFilePath: activeWorkflowWorkingFilePath ?? undefined,
            executionState,
            currentStep,
            totalSteps,
          }
        : null,
    [
      activeWorkflowId,
      activeWorkflowWorkingFilePath,
      currentStep,
      displayedViewAddress,
      executionState,
      fileName,
      loadedWorkflows,
      totalSteps,
      workflowName,
    ]
  );

  const effectiveLoadedWorkflows = useMemo(
    () =>
      syntheticActiveWorkflow
        ? [...loadedWorkflows, syntheticActiveWorkflow]
        : loadedWorkflows,
    [loadedWorkflows, syntheticActiveWorkflow]
  );

  // Which loaded instances belong in the dropdown's pinned running region.
  // Executing (RUNNING/PAUSING) always qualifies; PAUSED only qualifies for a
  // workflow that was observed executing here (see
  // `uiStore.observedRunningWorkflowIds`). A lineage merely *opened* while its
  // latest run sits paused on disk therefore stays an ordinary lineage row,
  // where its PAUSED badge already comes straight off disk, and where a
  // Resume/Stop pair can't claim a run it doesn't identify: a lineage may hold
  // many paused runs while only ever executing one.
  // A sub-workflow child folds into its root run's row
  // (`withoutFoldedChildRuns`): children have no dropdown rows of their own.
  const runningSectionWorkflows = useMemo(
    () =>
      withoutFoldedChildRuns(
        effectiveLoadedWorkflows.filter(
          (workflow) =>
            isWorkflowRunning(workflow.executionState) ||
            observedRunningWorkflowIds.has(workflow.id)
        )
      ),
    [effectiveLoadedWorkflows, observedRunningWorkflowIds]
  );
  // Lineages represented by a running row — the only ones a recent row must
  // stand down for, so that one lineage never renders twice.
  const runningSectionWorkflowKeys = useMemo(
    () =>
      new Set(
        runningSectionWorkflows
          .map((workflow) => workflow.workflowKey)
          .filter((key): key is WorkflowKey => key !== undefined)
      ),
    [runningSectionWorkflows]
  );

  const recentWorkflowHasActiveTerminal = useCallback(
    (workflow: RecentWorkflow) =>
      (workflow.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        activeTerminalRunAddresses.has(
          `${workflow.address.workflowKey}:${workflow.address.runRef}`
        )) ||
      effectiveLoadedWorkflows.some(
        (w) =>
          w.workflowKey === workflow.address.workflowKey &&
          activeTerminalWorkflowIds.has(w.id)
      ),
    [
      activeTerminalWorkflowIds,
      activeTerminalRunAddresses,
      effectiveLoadedWorkflows,
    ]
  );

  // Local state
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [dropdownTop, setDropdownTop] = useState(0);
  const [dropdownLeft, setDropdownLeft] = useState(0);
  const [dropdownWidth, setDropdownWidth] = useState<number | null>(null);
  // True only while the exit transition is playing — lets the dropdown stay
  // mounted (with its pre-close content/filters) through the fade so closing
  // animates instead of the list re-filtering out from under it.
  const [isDropdownClosing, setIsDropdownClosing] = useState(false);
  const [workflowSearch, setWorkflowSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedWorkflowStates, setSelectedWorkflowStates] = useState<
    string[]
  >(() => [...ALL_WORKFLOW_STATES]);
  const [selectedWorkflowHarnesses, setSelectedWorkflowHarnesses] = useState<
    string[]
  >(() => [...ALL_WORKFLOW_HARNESSES]);
  const [selectedScheduleStates, setSelectedScheduleStates] = useState<
    string[]
  >(() => [...ALL_WORKFLOW_SCHEDULE_FILTERS]);
  const [workflowDateFilter, setWorkflowDateFilter] = useState<DateRangeFilter>(
    DEFAULT_DATE_RANGE_FILTER
  );
  const [favoriteWorkflowsOnly, setFavoriteWorkflowsOnly] = useState(false);
  // Pending lineage or run address waiting for delete confirmation.
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(
    null
  );
  const sortedRecentWorkflows = useMemo(
    () => sortRecentWorkflows(recentWorkflows),
    [recentWorkflows]
  );
  // Dropdown view state — ephemeral per-open-session, reset on close. Drilling
  // into a lineage swaps the workflow list for its run panel without closing
  // the dropdown; the same two views are what the badge/chevron/back triggers
  // navigate between (RUN_NAVIGATION_UX_PLAN.md).
  const [dropdownView, setDropdownView] = useState<
    (typeof WORKFLOW_DROPDOWN_VIEWS)[keyof typeof WORKFLOW_DROPDOWN_VIEWS]
  >(WORKFLOW_DROPDOWN_VIEWS.WORKFLOWS);
  const [drilledWorkflow, setDrilledWorkflow] = useState<RunPanelTarget | null>(
    null
  );
  // The run panel remains mounted while returning to the workflow list so its
  // slide-right exit is visible instead of the two views swapping abruptly.
  // Opening from a workflow-row indicator is a lateral drill-in (animated); the
  // header's Run N button opens the dropdown directly in this view, so its
  // dropdown reveal is enough motion by itself.
  const {
    isLeaving: isRunPanelLeaving,
    className: runDrawerClassName,
    enter: enterRunDrawer,
    leave: leaveRunDrawer,
    reset: resetRunDrawer,
    onAnimationEnd: handleRunPanelAnimationEnd,
  } = useDrawerTransition(() => {
    setDropdownView(WORKFLOW_DROPDOWN_VIEWS.WORKFLOWS);
    setDrilledWorkflow(null);
  });
  // The schedule panel slides over whichever view is open (the list or the
  // run panel), so Back returns there without a separate view stack. The
  // opener regains focus when the panel leaves.
  const [scheduleTarget, setScheduleTarget] = useState<{
    target: WorkflowContextMenuTarget;
    opener: HTMLElement | null;
  } | null>(null);
  const {
    isLeaving: isSchedulePanelLeaving,
    className: scheduleDrawerClassName,
    enter: enterScheduleDrawer,
    leave: leaveScheduleDrawer,
    reset: resetScheduleDrawer,
    onAnimationEnd: handleSchedulePanelAnimationEnd,
  } = useDrawerTransition(() => {
    const opener = scheduleTarget?.opener;
    setScheduleTarget(null);
    if (opener?.isConnected) opener.focus();
  });

  // While a cross-lineage switch is in flight the workflow store still holds
  // the previous workflow's definition. Show the switch target immediately so
  // the click visibly took effect before the snapshot lands. Computed early
  // (rather than just before render) since the run-identity badge's opener
  // also needs it to name the lineage it's drilling into.
  const displayName = useWorkflowDisplayName();
  const isNewWorkflow =
    fileName === DEFAULT_WORKFLOW_NAME && !workflowName && totalSteps === 0;

  // Diagnostic logging for the "running badge never appears on start" bug —
  // logs whenever the header badge's own visibility condition flips, so it
  // can be correlated against the workflowStore transition logs (see
  // workflowStore.ts's setExecutionState/loadWorkflow) and confirm whether
  // the store ever reached RUNNING while this was still false.
  // A prepared-but-unstarted run is IDLE too, but it is the one idle state worth
  // naming: it tells the user they are editing a run that has not run yet.
  const viewedRunUnstarted = useIsViewedRunUnstarted();
  const showExecutionBadge =
    !!executionState &&
    (executionState !== EXECUTION_STATES.IDLE || viewedRunUnstarted);
  const prevShowExecutionBadgeRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (prevShowExecutionBadgeRef.current === showExecutionBadge) {
      return;
    }
    prevShowExecutionBadgeRef.current = showExecutionBadge;
    WebviewLog.debug(
      `[WorkflowSwitcher] header badge visible=${showExecutionBadge} ` +
        `(executionState=${executionState}, fileName="${fileName || "(none)"}", ` +
        `workflowKey=${displayedViewAddress?.workflowKey ?? "(none)"})`
    );
  }, [showExecutionBadge, executionState, fileName, displayedViewAddress]);

  const isMobile = useIsMobile();
  const wfStatusSize = isMobile
    ? WORKFLOW_STATUS_BUTTON_SIZES.touch
    : WORKFLOW_STATUS_BUTTON_SIZES.default;
  // Two independent width measurements: the main button's own content width
  // drives its terminal/worktree icons and badge abbreviation, while the
  // dropdown popup's width drives its rows. Measuring the *main button*
  // rather than the whole split-button control matters because the control
  // also has a separator, an optional run-identity-badge segment, and the
  // dropdown-trigger button eating into its width — a control comfortably
  // above a "not narrow" threshold can still leave the main button too tight
  // to fit its terminal icon + worktree icon + execution badge alongside the
  // name. Since name/terminal/worktree/badge sit in one `overflow-hidden` flex
  // row (name is the only shrinkable one), that mismatch let a freshly running
  // workflow's execution badge get visually clipped the moment the terminal
  // icon appeared, even though `executionState` was already correctly RUNNING.
  //
  // Deliberately two separate thresholds on the same measured width, not one:
  // the execution badge (and the sibling RunIdentityBadge label below, which
  // shares this same signal) can afford to drop to icon-only well before the
  // terminal/worktree icons should disappear, so tying all of them to a
  // single breakpoint either hid the terminal/branch icons too eagerly or
  // kept the badge in full-text mode too long. `isNarrow` (320) is the badge
  // breakpoint; `isVeryNarrow` (220, the row-budget-derived value this used to
  // be the sole threshold at) hides only the terminal/worktree icons, so they
  // stay visible through medium widths and only drop at genuinely tight ones.
  // Both refs must observe the same node — merged below — so their widths
  // never disagree. useElementNarrow's built-in hysteresis (see its doc
  // comment) is what stops the badge/RunIdentityBadge label from flipping
  // back and forth every animation frame right at its threshold; do not route
  // either measurement through a bare threshold comparison of your own.
  const [narrowRef, isNarrow] = useElementNarrow<HTMLButtonElement>(320);
  // The header's third segment: the run on screen, or a definition's Test runs.
  const runSegment = useRunIdentitySegment(displayName, isNarrow);
  // A Test run panel lists its inline workflow's Test runs; their lineage is
  // known once the host's list names it (never, for a path not yet tested).
  const testRunPanelList = useInlineTestRunStore((s) =>
    drilledWorkflow?.testRuns
      ? s.runLists[workflowViewAddressKey(drilledWorkflow.testRuns.address)]
      : undefined
  );
  const runPanelWorkflowKey: WorkflowKey | undefined = drilledWorkflow
    ? drilledWorkflow.testRuns
      ? (drilledWorkflow.testRuns.workflowKey ??
        (testRunPanelList?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED
          ? testRunPanelList.workflowKey
          : undefined))
      : drilledWorkflow.workflowKey
    : undefined;
  const [veryNarrowRef, isVeryNarrow] =
    useElementNarrow<HTMLButtonElement>(220);
  const mergedMainButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      narrowRef(node);
      veryNarrowRef(node);
    },
    [narrowRef, veryNarrowRef]
  );
  const [dropdownTierRef, dropdownRowTier] = useElementTier<
    WorkflowRowTier,
    HTMLDivElement
  >(resolveWorkflowRowTier, WORKFLOW_ROW_TIERS.STACKED);

  // Refs
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Whichever split-button segment opened the dropdown — Escape restores
  // focus here rather than leaving it stranded on an unmounting popup.
  const dropdownOpenerRef = useRef<HTMLElement | null>(null);

  const mergedDropdownRef = useCallback(
    (node: HTMLDivElement | null) => {
      dropdownRef.current = node;
      dropdownTierRef(node);
    },
    [dropdownTierRef]
  );

  const updateDropdownTop = useCallback(() => {
    const container = containerRef.current;
    if (!container) {
      setDropdownTop(0);
      setDropdownLeft(0);
      setDropdownWidth(null);
      return;
    }

    // Anchor the dropdown to the status control's own bottom (not the header's). The header can
    // have a second row of controls beneath the status (medium/narrow tiers), so anchoring to the
    // header bottom would leave that controls row wedged between the status button and the dropdown
    // list. Opening from the control's bottom makes the list expand directly from where it's invoked.
    const rect = container.getBoundingClientRect();
    const desktopDropdownWidth = Math.min(
      WORKFLOW_DROPDOWN_TARGET_WIDTH,
      window.innerWidth
    );
    const alignedDropdownWidth = isMobile
      ? rect.width
      : Math.max(rect.width, desktopDropdownWidth);
    const centeredLeft = rect.left + rect.width / 2 - alignedDropdownWidth / 2;
    const clampedLeft = Math.max(
      0,
      Math.min(centeredLeft, window.innerWidth - alignedDropdownWidth)
    );
    setDropdownTop(rect.bottom);
    setDropdownLeft(clampedLeft);
    setDropdownWidth(alignedDropdownWidth);
  }, [isMobile]);

  // Some engines resolve untouched rows inside vertical scrollers against the
  // usable content box while touch/hover resolves them under the scrollbar.
  // Measure the natural usable row width and lock every row to it so outlines
  // stay visible and metadata columns cannot jump sideways.
  const syncWorkflowRowWidthLock = useCallback(() => {
    const dropdown = dropdownRef.current;
    const scrollContainer = dropdown?.querySelector(
      dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS
        ? ".run-panel-items"
        : ".workflow-menu-items, .running-workflow-items"
    );
    if (!dropdown || !scrollContainer) {
      return;
    }

    dropdown.style.removeProperty(WORKFLOW_ROW_WIDTH_CSS_VAR);

    const naturalRows = Array.from(
      scrollContainer.querySelectorAll(WORKFLOW_ROW_SELECTOR)
    )
      .map((row) => row.getBoundingClientRect().width)
      .filter((width) => width > 0);

    if (naturalRows.length === 0) {
      return;
    }

    const usableWidth = Math.min(...naturalRows);
    dropdown.style.setProperty(
      WORKFLOW_ROW_WIDTH_CSS_VAR,
      `${roundMetric(usableWidth)}px`
    );
  }, [dropdownView]);

  // ResizeObserver + window resize run for the component's whole lifetime (not just
  // while open) so dropdownTop/Left/Width are already correct the instant the user
  // clicks the trigger — opening doesn't need to wait a frame to reposition, it just
  // reveals. The scroll listener stays scoped to isDropdownOpen since it only matters
  // for keeping an already-visible popup glued to its anchor as the page scrolls.
  useLayoutEffect(() => {
    updateDropdownTop();

    const container = containerRef.current;
    if (!container) {
      return;
    }

    const resizeObserver = new ResizeObserver(() => {
      updateDropdownTop();
    });
    resizeObserver.observe(container);
    window.addEventListener("resize", updateDropdownTop);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", updateDropdownTop);
    };
  }, [updateDropdownTop]);

  useLayoutEffect(() => {
    if (!isDropdownOpen) {
      return;
    }

    window.addEventListener("scroll", updateDropdownTop, true);
    return () => {
      window.removeEventListener("scroll", updateDropdownTop, true);
    };
  }, [isDropdownOpen, updateDropdownTop]);

  useEffect(() => {
    const dropdown = dropdownRef.current;
    if (!isDropdownOpen || !dropdown) {
      return;
    }

    const animationFrameIds: number[] = [];
    const timeoutIds: number[] = [];

    const scheduleWidthLock = () => {
      const frameId = window.requestAnimationFrame(() => {
        syncWorkflowRowWidthLock();
      });
      animationFrameIds.push(frameId);
    };

    const mutationObserver = new MutationObserver((mutations) => {
      if (mutations.some((mutation) => mutation.type === "childList")) {
        scheduleWidthLock();
      }
    });
    mutationObserver.observe(dropdown, {
      childList: true,
      subtree: true,
    });

    const resizeObserver = new ResizeObserver(() => {
      scheduleWidthLock();
    });
    resizeObserver.observe(dropdown);
    const scrollContainer = dropdown.querySelector(
      dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS
        ? ".run-panel-items"
        : ".workflow-menu-items, .running-workflow-items"
    );
    if (scrollContainer) {
      resizeObserver.observe(scrollContainer);
    }

    const handleResize = () => {
      dropdown.style.removeProperty(WORKFLOW_ROW_WIDTH_CSS_VAR);
      scheduleWidthLock();
    };

    dropdown.style.removeProperty(WORKFLOW_ROW_WIDTH_CSS_VAR);
    scheduleWidthLock();
    timeoutIds.push(window.setTimeout(scheduleWidthLock, 50));
    window.addEventListener("resize", handleResize);

    return () => {
      mutationObserver.disconnect();
      resizeObserver.disconnect();
      window.removeEventListener("resize", handleResize);
      timeoutIds.forEach((timeoutId) => window.clearTimeout(timeoutId));
      animationFrameIds.forEach((frameId) =>
        window.cancelAnimationFrame(frameId)
      );
      dropdown.style.removeProperty(WORKFLOW_ROW_WIDTH_CSS_VAR);
    };
  }, [dropdownView, isDropdownOpen, syncWorkflowRowWidthLock]);

  // Closing plays a fade/clip-path transition before the popup actually
  // unmounts. isDropdownOpen (and therefore the rendered list content) stays
  // put until the transition finishes — clearing the search filter immediately
  // instead would re-filter the list mid-fade and make the animation look
  // broken or instant. finishClosingDropdown is the single place that actually
  // flips isDropdownOpen off; it's called from both the transitionend handler
  // and a fallback timer below so a missed/short-circuited transition (e.g. the
  // opacity class never actually changing) can never leave the dropdown wedged
  // in a permanently-closing state that ignores further toggle clicks.
  const closeDropdownTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  const finishClosingDropdown = useCallback(() => {
    if (closeDropdownTimeoutRef.current) {
      clearTimeout(closeDropdownTimeoutRef.current);
      closeDropdownTimeoutRef.current = null;
    }
    setIsDropdownClosing(false);
    setIsDropdownOpen(false);
    resetRunDrawer();
    resetScheduleDrawer();
    setWorkflowSearch("");
    // Dropdown view state is per-open-session — reset so the next open
    // starts from whichever entry view its own trigger implies.
    setDropdownView(WORKFLOW_DROPDOWN_VIEWS.WORKFLOWS);
    setDrilledWorkflow(null);
    setScheduleTarget(null);
  }, [resetRunDrawer, resetScheduleDrawer]);

  useEffect(() => {
    return () => {
      if (closeDropdownTimeoutRef.current) {
        clearTimeout(closeDropdownTimeoutRef.current);
      }
    };
  }, []);

  const closeDropdown = useCallback(() => {
    if (!isDropdownOpen || isDropdownClosing) {
      return;
    }
    setIsDropdownClosing(true);
    if (closeDropdownTimeoutRef.current) {
      clearTimeout(closeDropdownTimeoutRef.current);
    }
    // Safety net: fires slightly after the 220ms exit transition in case
    // transitionend never arrives, so a toggle click can never get stuck.
    closeDropdownTimeoutRef.current = setTimeout(finishClosingDropdown, 320);
  }, [isDropdownOpen, isDropdownClosing, finishClosingDropdown]);

  const handleDropdownTransitionEnd = useCallback(
    (event: React.TransitionEvent<HTMLDivElement>) => {
      if (
        event.target !== event.currentTarget ||
        event.propertyName !== "opacity"
      ) {
        return;
      }
      if (isDropdownClosing) {
        finishClosingDropdown();
      }
    },
    [isDropdownClosing, finishClosingDropdown]
  );

  const filtersActive =
    selectedWorkflowStates.length !== ALL_WORKFLOW_STATES.length ||
    selectedScheduleStates.length !== ALL_WORKFLOW_SCHEDULE_FILTERS.length ||
    selectedWorkflowHarnesses.length !== ALL_WORKFLOW_HARNESSES.length ||
    workflowDateFilter.from.length > 0 ||
    workflowDateFilter.to.length > 0 ||
    favoriteWorkflowsOnly;

  const resetWorkflowFilters = useCallback(() => {
    setSelectedWorkflowStates([...ALL_WORKFLOW_STATES]);
    setSelectedScheduleStates([...ALL_WORKFLOW_SCHEDULE_FILTERS]);
    setSelectedWorkflowHarnesses([...ALL_WORKFLOW_HARNESSES]);
    setWorkflowDateFilter(DEFAULT_DATE_RANGE_FILTER);
    setFavoriteWorkflowsOnly(false);
  }, []);

  const handleToggleFilters = useCallback(() => {
    setFiltersOpen((open) => !open);
  }, []);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target;
      const isDropdownPortalClick =
        target instanceof Element &&
        target.closest(".cy-dropdown-popup, .context-menu");
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node) &&
        !isDropdownPortalClick
      ) {
        closeDropdown();
      }
    };

    if (isDropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () =>
        document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [closeDropdown, isDropdownOpen]);

  // True while naming a fresh Ctrl+N workflow (see handleKeyDown).
  const namingNewWorkflowRef = useRef(false);
  const requestPromptEditorFocus = useEditorStore(
    (state) => state.requestPromptEditorFocus
  );

  // Focus input when editing starts. A layout effect, not a passive one: when
  // a tap on New starts naming (below), the focus() must land while that tap
  // is still being handled or iOS never raises the keyboard, and a passive
  // effect is not guaranteed to run before the gesture ends.
  useLayoutEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  // Naming started by a New gesture before the blank workflow exists. Holds
  // the workflow key on screen at the time, so the blank workflow's arrival
  // is recognised even when the previous workflow was also a blank one.
  const awaitingNewWorkflowRef = useRef<{
    previousWorkflowKey: WorkflowKey | undefined;
    pendingName: string | null;
  } | null>(null);
  const newWorkflowNamingRequest = useUiStore(
    (s) => s.newWorkflowNamingRequest
  );
  const displayedWorkflowKey = displayedViewAddress?.workflowKey;
  const displayedWorkflowKeyRef = useRef(displayedWorkflowKey);
  displayedWorkflowKeyRef.current = displayedWorkflowKey;

  // A layout effect so its setState renders synchronously, inside the tap
  // that bumped the request (see startNewBlankWorkflow). Only a request made
  // while mounted counts: a header tier change remounts this component, and
  // an earlier request must not restart naming then.
  const handledNamingRequestRef = useRef(newWorkflowNamingRequest);
  useLayoutEffect(() => {
    if (newWorkflowNamingRequest === handledNamingRequestRef.current) {
      return;
    }
    handledNamingRequestRef.current = newWorkflowNamingRequest;
    awaitingNewWorkflowRef.current = {
      previousWorkflowKey: displayedWorkflowKeyRef.current,
      pendingName: null,
    };
    setEditValue("");
    namingNewWorkflowRef.current = true;
    setIsEditing(true);
  }, [newWorkflowNamingRequest]);

  // The backend represents a fresh blank workflow as "New Workflow" with no
  // custom name or steps. Focus it when that state arrives from the header's
  // New button, including when the component mounts into that state.
  useEffect(() => {
    if (!isNewWorkflow) {
      return;
    }

    const awaiting = awaitingNewWorkflowRef.current;
    if (awaiting) {
      if (displayedWorkflowKey === awaiting.previousWorkflowKey) {
        // Still the workflow that was on screen when New was tapped.
        return;
      }
      // The blank workflow the gesture asked for has arrived. Naming has
      // been under way since the tap, so keep what was typed rather than
      // clearing it, and apply a name already committed before the workflow
      // existed (it would otherwise have renamed the previous workflow).
      awaitingNewWorkflowRef.current = null;
      if (awaiting.pendingName !== null) {
        postWorkflowDefinitionMutation(vscode, {
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
          workflowName: awaiting.pendingName,
        });
      }
      return;
    }

    setEditValue("");
    namingNewWorkflowRef.current = true;
    setIsEditing(true);
  }, [displayedWorkflowKey, isNewWorkflow, vscode]);

  // Start editing workflow name
  const startEditing = useCallback(() => {
    if (!fileName) return;
    // Mid-switch the store still holds the previous workflow's name while the
    // displayed address already targets the new one — a rename here would pair
    // the old name with the new address. Wait for the snapshot.
    if (pendingRunViewSwitch) return;
    awaitingNewWorkflowRef.current = null;
    setEditValue(workflowName || getWorkflowNameFromPath(fileName));
    namingNewWorkflowRef.current = false;
    setIsEditing(true);
  }, [fileName, pendingRunViewSwitch, workflowName]);

  // Save edited workflow name
  const saveEdit = useCallback(() => {
    const newName = editValue.trim();
    const awaiting = awaitingNewWorkflowRef.current;
    if (awaiting) {
      // The blank workflow hasn't arrived yet; the rename is posted when it
      // does (see the isNewWorkflow effect above).
      awaiting.pendingName = newName || null;
      setIsEditing(false);
      return;
    }
    if (!newName) {
      setIsEditing(false);
      return;
    }

    const currentName = workflowName || getWorkflowNameFromPath(fileName || "");
    if (newName !== currentName) {
      // Rename must carry the displayed address/revisions so a promoted run's
      // head is renamed in place — without it the backend falls back to the
      // instance-bound path, which renames whatever run the lineage instance
      // currently holds instead of the viewed run.
      postWorkflowDefinitionMutation(vscode, {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
        workflowName: newName,
      });
    }

    setIsEditing(false);
  }, [editValue, workflowName, fileName, vscode]);

  // Cancel editing
  const cancelEdit = useCallback(() => {
    setIsEditing(false);
  }, []);

  // Handle input key events. Ctrl+N → name → Tab → prompt is the keyboard
  // path through a new workflow: the prompt editor is far away in DOM order,
  // so Tab hands focus to it explicitly. Enter does too while naming a fresh
  // Ctrl+N workflow, but only saves when renaming an existing one.
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === KEYBOARD_KEYS.ENTER) {
      const continueToPrompt = namingNewWorkflowRef.current;
      saveEdit();
      if (continueToPrompt) requestPromptEditorFocus();
    } else if (e.key === KEYBOARD_KEYS.TAB && !e.shiftKey) {
      e.preventDefault();
      saveEdit();
      requestPromptEditorFocus();
    } else if (e.key === KEYBOARD_KEYS.ESCAPE) {
      cancelEdit();
    }
  };

  // Back always returns to the workflow list — even entering via the badge.
  // It remains mounted behind the drawer, so its filters and scroll position
  // survive the round trip without a separate restoration step.
  const handleBackToWorkflowList = useCallback(() => {
    if (dropdownView !== WORKFLOW_DROPDOWN_VIEWS.RUNS || isRunPanelLeaving) {
      return;
    }
    leaveRunDrawer();
  }, [dropdownView, isRunPanelLeaving, leaveRunDrawer]);

  // Back out of the schedule panel to whichever view it slid over.
  const handleBackFromSchedule = useCallback(() => {
    if (!scheduleTarget || isSchedulePanelLeaving) return;
    leaveScheduleDrawer();
  }, [scheduleTarget, isSchedulePanelLeaving, leaveScheduleDrawer]);

  // Back from whichever drawer is on top: the schedule panel, then the run panel.
  const handleBackFromTopDrawer = useCallback(() => {
    if (scheduleTarget) {
      handleBackFromSchedule();
      return;
    }
    handleBackToWorkflowList();
  }, [handleBackFromSchedule, handleBackToWorkflowList, scheduleTarget]);

  // Toggle dropdown
  const toggleDropdown = useCallback(() => {
    if (!isDropdownOpen) {
      updateDropdownTop();
      setWorkflowSearch("");
      WebviewLog.debug(
        `[WorkflowSwitcher:toggleDropdown] opening dropdown — requesting workflows list. ` +
          `Current loadedWorkflows: [${loadedWorkflows.map((w) => `inst:${w.id.slice(0, 8)}(name="${w.workflowName || "(empty)"}", state=${w.executionState})`).join(", ") || "(none)"}], ` +
          (syntheticActiveWorkflow
            ? ` syntheticActive=inst:${syntheticActiveWorkflow.id.slice(0, 8)}(state=${syntheticActiveWorkflow.executionState}),`
            : "") +
          `activeWorkflowId=inst:${activeWorkflowId?.slice(0, 8) ?? "null"}, ` +
          `current fileName="${fileName || "(none)"}", workflowName="${workflowName || "(none)"}"`
      );
      // Request recent workflows and full loaded-workflows list from extension
      vscode.postMessage({ type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS });
      vscode.postMessage({ type: MESSAGE_TYPES.GET_WORKFLOWS_LIST });
      setIsDropdownClosing(false);
      setIsDropdownOpen(true);
      resetRunDrawer();
      resetScheduleDrawer();
      setDropdownView(WORKFLOW_DROPDOWN_VIEWS.WORKFLOWS);
      setDrilledWorkflow(null);
      setScheduleTarget(null);
      return;
    }
    if (isDropdownClosing) {
      WebviewLog.debug(
        "[WorkflowSwitcher:toggleDropdown] ignored — still playing the close transition"
      );
      return;
    }
    // Chevron re-click while a drawer (run panel, schedule panel) is showing
    // backs out of it instead of closing outright — matching the badge's own
    // "switch views, don't close" behavior when the other view is active.
    if (scheduleTarget || dropdownView !== WORKFLOW_DROPDOWN_VIEWS.WORKFLOWS) {
      handleBackFromTopDrawer();
      return;
    }
    closeDropdown();
  }, [
    isDropdownOpen,
    isDropdownClosing,
    dropdownView,
    scheduleTarget,
    vscode,
    loadedWorkflows,
    activeWorkflowId,
    fileName,
    syntheticActiveWorkflow,
    workflowName,
    updateDropdownTop,
    closeDropdown,
    handleBackFromTopDrawer,
    resetRunDrawer,
    resetScheduleDrawer,
  ]);

  // Switch to a loaded (running/paused) workflow
  const handleSwitchWorkflow = useCallback(
    (workflowId: string) => {
      const workflow = effectiveLoadedWorkflows.find(
        (w) => w.id === workflowId
      );
      setActiveWorkflowWorkingFilePath(workflow?.workingFilePath ?? null);
      if (workflow && isWorkflowRunning(workflow.executionState)) {
        useWorkflowStore.getState().clearHistoryOutputs();
        useUiStore.getState().clearHistoryView();
      }
      // Route through the same addressed load as handleSelectWorkflow (recent
      // list) rather than the raw instance-id SWITCH_WORKFLOW message, so
      // switching to a running/paused workflow gets the same optimistic header
      // rename, "Loading …" overlay, and interaction block that switching to a
      // completed one already gets from WorkflowSwitchOverlay — previously this
      // path never set pendingRunViewSwitch, so the overlay never appeared.
      // Falls back to the legacy message when a summary has no workflowKey yet
      // (shouldn't happen for a real running instance, but keeps this safe).
      if (workflow?.workflowKey) {
        const address: WorkflowViewAddress = workflow.runRef
          ? {
              workflowKey: workflow.workflowKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
              runRef: workflow.runRef,
            }
          : {
              workflowKey: workflow.workflowKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
            };
        navigateToWorkflowAddress(vscode, address, workflow.workflowName);
      } else {
        vscode.postMessage({
          type: MESSAGE_TYPES.SWITCH_WORKFLOW,
          workflowId,
        });
      }
      closeDropdown();
      closeFullscreenDrawers();
    },
    [
      closeDropdown,
      closeFullscreenDrawers,
      effectiveLoadedWorkflows,
      setActiveWorkflowWorkingFilePath,
      vscode,
    ]
  );

  // Load workflow from recent list
  const handleSelectWorkflow = useCallback(
    (address: WorkflowViewAddress) => {
      const selectedWorkflow = recentWorkflows.find((workflow) =>
        areWorkflowAddressesEqual(workflow.address, address)
      );
      if (
        selectedWorkflow &&
        ALL_WORKFLOW_STATES.includes(
          selectedWorkflow.executionState as ExecutionState
        )
      ) {
        // The address changes optimistically, so move the lightweight runtime
        // state with it. Otherwise Header keeps rendering the workflow we just
        // left until the asynchronous definition snapshot arrives.
        useWorkflowStore
          .getState()
          .setExecutionState(selectedWorkflow.executionState as ExecutionState);
      }
      // Names the pending switch so the header renames instantly and the
      // panel overlay can say what it is loading.
      navigateToWorkflowAddress(
        vscode,
        address,
        selectedWorkflow?.workflowName
      );
      closeDropdown();
      closeFullscreenDrawers();
    },
    [closeDropdown, closeFullscreenDrawers, recentWorkflows, vscode]
  );

  // Drill into a lineage's run panel from the workflow list's run-indicator
  // cell — never selects/loads the lineage, only swaps dropdown views.
  const handleDrillIntoRuns = useCallback(
    (workflow: RecentWorkflow) => {
      setDrilledWorkflow({
        workflowKey: workflow.address.workflowKey,
        workflowName: workflow.workflowName,
      });
      enterRunDrawer(true);
      setDropdownView(WORKFLOW_DROPDOWN_VIEWS.RUNS);
      if (workflow.address.workflowKey !== displayedViewAddress?.workflowKey) {
        useRunSummaryCacheStore
          .getState()
          .ensureRunSummaries(
            workflow.address.workflowKey,
            workflow.lastModifiedAt
          );
      }
    },
    [displayedViewAddress, enterRunDrawer]
  );

  // The run-identity badge always drills into the *displayed* lineage's own
  // panel, so its summaries are already in uiStore — no fetch needed.
  const handleOpenDisplayedRunPanel = useCallback(() => {
    if (!runSegment) return;
    const target = runSegment.panel;
    const alreadyShowingThisPanel =
      isDropdownOpen &&
      !isDropdownClosing &&
      !scheduleTarget &&
      dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS &&
      isSameRunPanel(drilledWorkflow, target);
    if (alreadyShowingThisPanel) {
      closeDropdown();
      return;
    }
    updateDropdownTop();
    setIsDropdownClosing(false);
    setIsDropdownOpen(true);
    enterRunDrawer(false);
    resetScheduleDrawer();
    setScheduleTarget(null);
    setDrilledWorkflow(target);
    // An inline workflow's Test runs are asked for afresh each time: a test
    // may have started or finished since the label's count was read.
    if (target.testRuns && !target.testRuns.workflowKey) {
      useInlineTestRunStore.getState().requestRuns(target.testRuns.address);
    }
    setDropdownView(WORKFLOW_DROPDOWN_VIEWS.RUNS);
  }, [
    runSegment,
    isDropdownOpen,
    isDropdownClosing,
    dropdownView,
    drilledWorkflow,
    scheduleTarget,
    closeDropdown,
    updateDropdownTop,
    enterRunDrawer,
    resetScheduleDrawer,
  ]);

  // Escape backs out of the top drawer (schedule panel, then run panel), using
  // the same slide-right transition as the visible back button. From the
  // workflow list it still closes the dropdown and restores focus to the
  // segment that opened it.
  useEffect(() => {
    if (!isDropdownOpen) {
      return;
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== KEYBOARD_KEYS.ESCAPE) return;
      if (scheduleTarget || dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS) {
        handleBackFromTopDrawer();
        return;
      }
      const opener = dropdownOpenerRef.current;
      closeDropdown();
      opener?.focus();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [
    closeDropdown,
    dropdownView,
    handleBackFromTopDrawer,
    isDropdownOpen,
    scheduleTarget,
  ]);

  /** Delete one run; a Test run also leaves the Test run lists at once. */
  const deleteRun = useCallback(
    (address: WorkflowViewAddress) => {
      vscode.postMessage({
        type: MESSAGE_TYPES.DELETE_RUN_HISTORY,
        address,
      });
      if (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
        useInlineTestRunStore
          .getState()
          .dropRuns(address.workflowKey, address.runRef);
      }
    },
    [vscode]
  );

  const handleSelectRunPanelRow = useCallback(
    (address: WorkflowViewAddress) => {
      const testRuns = drilledWorkflow?.testRuns;
      if (testRuns && address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
        // A Test run opens as a frame, under the trail back to what it tests.
        openTestRunAsFrame({
          workflowKey: address.workflowKey,
          runRef: address.runRef,
          base: testRuns.address.base,
          inlinePath: testRuns.address.inlinePath,
          frameLabels: testRuns.frameLabels,
        });
      } else {
        navigateToWorkflowAddress(
          vscode,
          address,
          drilledWorkflow?.workflowName
        );
      }
      closeDropdown();
    },
    [closeDropdown, drilledWorkflow, vscode]
  );

  const handleDeleteRunPanelRow = useCallback(
    (runRef: RunRef, requestConfirmation = false) => {
      if (!drilledWorkflow) return;
      const address = {
        workflowKey: runPanelWorkflowKey ?? drilledWorkflow.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      } as const;
      if (requestConfirmation && globalSettings.confirmDeleteOperations) {
        setPendingDelete({ address, scope: WORKFLOW_DELETE_SCOPES.RUN });
        return;
      }
      deleteRun(address);
    },
    [
      deleteRun,
      drilledWorkflow,
      globalSettings.confirmDeleteOperations,
      runPanelWorkflowKey,
    ]
  );

  const handleDeleteAllRunsInPanel = useCallback(() => {
    if (!drilledWorkflow) return;
    const workflowKey = runPanelWorkflowKey ?? drilledWorkflow.workflowKey;
    vscode.postMessage({
      type: MESSAGE_TYPES.DELETE_ALL_RUNS_FOR_LINEAGE,
      workflowKey,
    });
    useInlineTestRunStore.getState().dropRuns(workflowKey);
  }, [drilledWorkflow, runPanelWorkflowKey, vscode]);

  // Remove a single entry from recent workflow history — shows confirm modal or deletes directly
  const handleRemoveWorkflow = useCallback(
    (address: WorkflowViewAddress) => {
      if (!globalSettings.confirmDeleteOperations) {
        // Skip modal — user opted out of delete confirmation
        vscode.postMessage({
          type: MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY,
          address,
        });
        setRecentWorkflows(
          useUiStore
            .getState()
            .recentWorkflows.filter(
              (w) => w.address.workflowKey !== address.workflowKey
            )
        );
        return;
      }
      // Show confirmation modal
      setPendingDelete({ address, scope: WORKFLOW_DELETE_SCOPES.LINEAGE });
    },
    [globalSettings.confirmDeleteOperations, setRecentWorkflows, vscode]
  );

  // Confirmed: actually remove the workflow history entry
  const handleRemoveWorkflowConfirm = useCallback(() => {
    if (!pendingDelete) return;
    switch (pendingDelete.scope) {
      case WORKFLOW_DELETE_SCOPES.RUN:
        deleteRun(pendingDelete.address);
        break;
      case WORKFLOW_DELETE_SCOPES.LINEAGE:
        vscode.postMessage({
          type: MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY,
          address: pendingDelete.address,
        });
        setRecentWorkflows(
          useUiStore
            .getState()
            .recentWorkflows.filter(
              (w) => w.address.workflowKey !== pendingDelete.address.workflowKey
            )
        );
        break;
      default:
        assertNever(pendingDelete.scope);
    }
    setPendingDelete(null);
  }, [deleteRun, pendingDelete, setRecentWorkflows, vscode]);

  const handleRemoveWorkflowCancel = useCallback(() => {
    setPendingDelete(null);
  }, []);

  const pendingDeleteName = pendingDelete
    ? (recentWorkflows.find(
        (workflow) =>
          workflow.address.workflowKey === pendingDelete.address.workflowKey
      )?.workflowName ?? pendingDelete.address.workflowKey)
    : "";

  const handleToggleFavorite = useCallback(
    (address: WorkflowViewAddress) => {
      vscode.postMessage({
        type: MESSAGE_TYPES.TOGGLE_WORKFLOW_FAVORITE,
        address,
      });

      setRecentWorkflows(
        sortRecentWorkflows(
          useUiStore.getState().recentWorkflows.map((workflow) =>
            workflow.address.workflowKey === address.workflowKey
              ? {
                  ...workflow,
                  isFavorite: !(workflow.isFavorite ?? false),
                }
              : workflow
          )
        )
      );
    },
    [setRecentWorkflows, vscode]
  );

  const handleWorkflowContextMenuDelete = useCallback(
    (target: WorkflowContextMenuTarget) => {
      if (target.scope === WORKFLOW_DELETE_SCOPES.LINEAGE) {
        handleRemoveWorkflow(target.address);
        return;
      }
      if (target.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
        handleDeleteRunPanelRow(target.address.runRef, true);
      }
    },
    [handleDeleteRunPanelRow, handleRemoveWorkflow]
  );

  // Opens the schedule panel over the current view. From the header's context
  // menu the dropdown is closed, so open it straight into the panel (no
  // slide, the dropdown reveal is the motion) with the list beneath it.
  const handleEditSchedule = useCallback(
    (target: WorkflowContextMenuTarget, opener: HTMLElement | null) => {
      setScheduleTarget({ target, opener });
      if (isDropdownOpen && !isDropdownClosing) {
        enterScheduleDrawer(true);
        return;
      }
      if (closeDropdownTimeoutRef.current) {
        clearTimeout(closeDropdownTimeoutRef.current);
        closeDropdownTimeoutRef.current = null;
      }
      updateDropdownTop();
      vscode.postMessage({ type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS });
      vscode.postMessage({ type: MESSAGE_TYPES.GET_WORKFLOWS_LIST });
      setIsDropdownClosing(false);
      setIsDropdownOpen(true);
      resetRunDrawer();
      setDropdownView(WORKFLOW_DROPDOWN_VIEWS.WORKFLOWS);
      setDrilledWorkflow(null);
      enterScheduleDrawer(false);
    },
    [
      enterScheduleDrawer,
      isDropdownClosing,
      isDropdownOpen,
      resetRunDrawer,
      updateDropdownTop,
      vscode,
    ]
  );

  const handleDuplicateWorkflow = useCallback(
    (target: WorkflowContextMenuTarget, opener: HTMLElement | null) => {
      openDuplicateWorkflowDialog(
        {
          source: target.address,
          workflowName: target.workflowName,
        },
        opener
      );
    },
    [openDuplicateWorkflowDialog]
  );

  const {
    openContextMenu: openWorkflowContextMenu,
    workflowContextMenuPortal,
  } = useWorkflowContextMenu({
    onDuplicate: handleDuplicateWorkflow,
    onToggleFavorite: handleToggleFavorite,
    onDelete: handleWorkflowContextMenuDelete,
    onCloseDropdown: closeDropdown,
    onEditSchedule: handleEditSchedule,
  });

  const openDisplayedWorkflowContextMenu = useCallback(
    (x: number, y: number, opener: HTMLElement | null = null) => {
      if (!displayedViewAddress) return;
      // Inside an inline workflow the menu acts on the workflow it belongs to
      // (an inline workflow has no lineage of its own to favorite, schedule,
      // duplicate or delete); those actions leave the inline workflow first.
      const isInline =
        displayedViewAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
      const menuAddress = isInline
        ? displayedViewAddress.base
        : displayedViewAddress;
      const displayedLineage = recentWorkflows.find(
        (workflow) => workflow.address.workflowKey === menuAddress.workflowKey
      );
      openWorkflowContextMenu(
        x,
        y,
        {
          address: menuAddress,
          workflowName: isInline ? inlineRootLabel() : displayName,
          scope: WORKFLOW_DELETE_SCOPES.LINEAGE,
          isFavorite: displayedLineage?.isFavorite,
          schedule: displayedLineage?.schedule,
          scheduleNextRunAt: displayedLineage?.scheduleNextRunAt,
          scheduleLastMissedAt: displayedLineage?.scheduleLastMissedAt,
          scheduleOnOtherHost: displayedLineage?.scheduleOnOtherHost,
          runDirectory: displayedRunDirectory ?? undefined,
          isExecuting: isWorkflowActive(executionState),
          isUnstarted: viewedRunUnstarted,
        },
        opener
      );
    },
    [
      displayName,
      displayedRunDirectory,
      displayedViewAddress,
      executionState,
      openWorkflowContextMenu,
      recentWorkflows,
      viewedRunUnstarted,
    ]
  );

  const workflowLongPressHandlers = useLongPress(
    openDisplayedWorkflowContextMenu
  );
  const handleWorkflowContextMenu = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      openDisplayedWorkflowContextMenu(
        event.clientX,
        event.clientY,
        getContextMenuOpener(event.currentTarget, event.target)
      );
    },
    [openDisplayedWorkflowContextMenu]
  );

  // Runtime actions target the stable run address, never an instance UUID.
  const handlePauseWorkflow = useCallback(
    (workflow: (typeof loadedWorkflows)[number]) => {
      const address = workflowRunAddress(workflow);
      if (address) usePauseRequestStore.getState().requestPause(address);
    },
    []
  );

  const handleCancelPauseWorkflow = useCallback(
    (workflow: (typeof loadedWorkflows)[number]) => {
      const address = workflowRunAddress(workflow);
      if (address) usePauseRequestStore.getState().cancelPause(address);
    },
    []
  );

  const handleResumeWorkflow = useCallback(
    (workflow: (typeof loadedWorkflows)[number]) => {
      const address = workflowRunAddress(workflow);
      if (address) sendMessage(MESSAGE_TYPES.RESUME_RUN, { address });
    },
    []
  );

  const handleStopWorkflow = useCallback(
    (workflow: (typeof loadedWorkflows)[number]) => {
      const address = workflowRunAddress(workflow);
      if (address) sendMessage(MESSAGE_TYPES.STOP_RUN, { address });
    },
    []
  );

  // Single flag drives opacity, clip-path, and visible/pointer-events together —
  // splitting these across separate conditions previously let the opacity class
  // go stale during close (it never changed, so the transitionend listener that
  // finalizes the close never fired, wedging the dropdown permanently "closing").
  const dropdownRevealed = isDropdownOpen && !isDropdownClosing && !isEditing;

  // Drives both the button's aria-label and its native title tooltip. Says
  // "workflows", not "recent workflows" — the dropdown lists every workflow
  // we find, not just recent ones.
  const workflowCountTooltip =
    recentWorkflows.length > 0
      ? `Show workflows: ${recentWorkflows.length} total`
      : "Show workflows";

  const normalizedWorkflowSearch = workflowSearch.trim().toLowerCase();
  const isFilteringWorkflows =
    normalizedWorkflowSearch.length > 0 || filtersActive;
  const workflowDateStartMs = getDateStartMs(workflowDateFilter.from);
  const workflowDateEndMs = getDateEndMs(workflowDateFilter.to);
  const scheduleNow = Date.now();
  const hostTimeZone = useUiStore((s) => s.hostTimeZone);
  const workflowMatchesSearch = (
    workflow: Pick<
      RecentWorkflow,
      | "workflowName"
      | "executionState"
      | "harness"
      | "lastModifiedAt"
      | "startedAt"
      | "isFavorite"
      | "schedule"
    > & {
      workflowKey?: string;
      address?: Pick<RecentWorkflow["address"], "workflowKey">;
      filePath?: string;
      workingFilePath?: string;
      completedAt?: number;
    }
  ) => {
    const isFavorite =
      workflow.isFavorite ??
      sortedRecentWorkflows.some(
        (recentWorkflow) =>
          recentWorkflow.address.workflowKey === workflow.workflowKey &&
          (recentWorkflow.isFavorite ?? false)
      );
    const workflowKey = workflow.workflowKey ?? workflow.address?.workflowKey;
    const matchingRecentLineage = sortedRecentWorkflows.find(
      (recentWorkflow) => recentWorkflow.address.workflowKey === workflowKey
    );
    // The recent lineage carries the host's next-run time; a row with no
    // recent entry falls back to its own schedule.
    const isScheduled =
      upcomingScheduleRunAt(
        matchingRecentLineage ?? workflow,
        scheduleNow,
        hostTimeZone
      ) !== null;

    if (
      (favoriteWorkflowsOnly && !isFavorite) ||
      (!selectedScheduleStates.includes(
        WORKFLOW_SCHEDULE_FILTER_VALUES.SCHEDULED
      ) &&
        isScheduled) ||
      (!selectedScheduleStates.includes(
        WORKFLOW_SCHEDULE_FILTER_VALUES.UNSCHEDULED
      ) &&
        !isScheduled) ||
      !selectedWorkflowStates.includes(workflow.executionState) ||
      (workflow.harness
        ? !selectedWorkflowHarnesses.includes(workflow.harness)
        : selectedWorkflowHarnesses.length !== ALL_WORKFLOW_HARNESSES.length)
    ) {
      return false;
    }

    const workflowTimestamp =
      workflow.lastModifiedAt ?? workflow.startedAt ?? workflow.completedAt;
    if (
      (workflowDateStartMs !== null || workflowDateEndMs !== null) &&
      workflowTimestamp === undefined
    ) {
      return false;
    }

    if (
      workflowTimestamp !== undefined &&
      workflowDateStartMs !== null &&
      workflowTimestamp < workflowDateStartMs
    ) {
      return false;
    }

    if (
      workflowTimestamp !== undefined &&
      workflowDateEndMs !== null &&
      workflowTimestamp > workflowDateEndMs
    ) {
      return false;
    }

    if (!normalizedWorkflowSearch) return true;

    return [
      workflow.workflowName,
      workflow.workflowKey,
      workflow.workingFilePath,
      workflow.executionState,
    ].some((value) => value?.toLowerCase().includes(normalizedWorkflowSearch));
  };

  const filteredRunningWorkflows = runningSectionWorkflows.filter(
    workflowMatchesSearch
  );
  // Each lineage has exactly one row, in the first section it belongs to:
  // Running, then Scheduled, then history. Scheduled holds upcoming schedules
  // only: a lineage drops back to history once its schedule can never fire
  // again, and while it runs its Running row carries the clock instead.
  const scheduledWorkflows: RecentWorkflow[] = [];
  const filteredRecentWorkflows: RecentWorkflow[] = [];
  for (const recentWorkflow of sortedRecentWorkflows) {
    if (
      runningSectionWorkflowKeys.has(recentWorkflow.address.workflowKey) ||
      !workflowMatchesSearch(recentWorkflow)
    ) {
      continue;
    }
    if (
      upcomingScheduleRunAt(recentWorkflow, scheduleNow, hostTimeZone) !== null
    ) {
      scheduledWorkflows.push(recentWorkflow);
    } else {
      filteredRecentWorkflows.push(recentWorkflow);
    }
  }
  // One lineage-keyed row per entry, running lineages first — this is the
  // unified navigation model step 0 of the run-navigation plan calls for:
  // running state is a property of a row, not a separate section, and a
  // lineage never appears twice (filteredRecentWorkflows already excludes
  // whatever has a running or scheduled row — and only those, so a
  // loaded-but-not-running lineage keeps its recent row rather than vanishing).
  const workflowListRows: UnifiedWorkflowRow[] = [
    ...filteredRunningWorkflows.map((workflow): UnifiedWorkflowRow => ({
      kind: WORKFLOW_ROW_KINDS.RUNNING,
      key: `running:${workflow.workflowKey ?? workflow.id}`,
      workflow,
      // The lineage's recent entry is excluded from the recent rows below
      // while it is running, but it is still the only source of the run
      // metadata the row's drill affordance needs.
      lineage: sortedRecentWorkflows.find(
        (recentWorkflow) =>
          recentWorkflow.address.workflowKey === workflow.workflowKey
      ),
      parentWorkflowName: sortedRecentWorkflows.find(
        (recentWorkflow) =>
          recentWorkflow.address.workflowKey ===
          (workflow.testRunOf ?? workflow.rootRun)?.workflowKey
      )?.workflowName,
    })),
    ...filteredRecentWorkflows.map((workflow): UnifiedWorkflowRow => ({
      kind: WORKFLOW_ROW_KINDS.RECENT,
      key: `recent:${workflow.address.workflowKey}`,
      workflow,
    })),
  ];

  // The list sits beneath every drawer; it is inert while one covers it.
  const isWorkflowListCovered =
    dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS || !!scheduleTarget;

  // ── Run panel (drill-in view) derived data ──────────────────────────────
  const drilledTestRuns = drilledWorkflow?.testRuns;
  const isDrilledLineageDisplayed =
    !!drilledWorkflow &&
    runPanelWorkflowKey === displayedViewAddress?.workflowKey &&
    // An inline address carries its parent's key, never a Test run lineage's.
    !(
      drilledTestRuns &&
      displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    );
  const drilledRecentEntry =
    drilledWorkflow && !drilledTestRuns
      ? recentWorkflows.find(
          (w) => w.address.workflowKey === drilledWorkflow.workflowKey
        )
      : undefined;
  const cachedRunSummaries = useRunSummaryCacheStore((s) =>
    drilledWorkflow ? s.entries[drilledWorkflow.workflowKey] : undefined
  );
  const runPanelSummaries = isDrilledLineageDisplayed
    ? runSummaries
    : drilledTestRuns
      ? testRunPanelList?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED
        ? testRunPanelList.runs.map((entry) => entry.summary)
        : []
      : (cachedRunSummaries?.runSummaries ?? []);
  // A run's delete confirmation names it as its row does ("Run 3", "Test run
  // #3"); its storage ID only when the panel no longer lists it.
  const pendingDeleteRunRef =
    pendingDelete?.address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
      ? pendingDelete.address.runRef
      : undefined;
  const pendingDeleteRunId =
    pendingDeleteRunRef === undefined
      ? undefined
      : runPanelSummaries.find(
          (summary) => summary.runRef === pendingDeleteRunRef
        )?.runId;
  const pendingDeleteRunLabel =
    pendingDeleteRunId !== undefined
      ? drilledTestRuns
        ? testRunCrumbLabel(pendingDeleteRunId)
        : `Run ${pendingDeleteRunId}`
      : `run "${pendingDeleteRunRef ?? ""}"`;
  const runPanelHasDraft =
    !drilledTestRuns &&
    (drilledRecentEntry?.runNav?.hasDraft ??
      (isDrilledLineageDisplayed &&
        displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT));
  const runPanelRows: RunPanelRow[] = drilledWorkflow
    ? [
        ...(runPanelHasDraft ? [{ kind: "draft" as const }] : []),
        ...runPanelSummaries.map((summary) => ({
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          summary,
        })),
      ]
    : [];
  const runPanelIsLoading = drilledWorkflow
    ? isDrilledLineageDisplayed
      ? false
      : drilledTestRuns
        ? testRunPanelList?.status !== INLINE_TEST_RUN_LIST_STATUSES.LOADED
        : !cachedRunSummaries ||
          cachedRunSummaries.status === RUN_SUMMARY_CACHE_STATUSES.LOADING
    : false;
  const runPanelLoadError =
    isDrilledLineageDisplayed || drilledTestRuns
      ? undefined
      : cachedRunSummaries?.status === RUN_SUMMARY_CACHE_STATUSES.ERROR
        ? (cachedRunSummaries.error ?? "Failed to load runs")
        : undefined;
  const runPanelExecutionRunRef = isDrilledLineageDisplayed
    ? executionRunRef
    : drilledTestRuns
      ? (runPanelSummaries.find((summary) =>
          isWorkflowActive(summary.executionState)
        )?.runRef ?? null)
      : (cachedRunSummaries?.executionRunRef ?? null);
  // The viewed run scrolls into view only for the displayed lineage's own
  // panel (opened via the badge) — drilling into another lineage has no
  // "already viewed" row to seek to.
  const runPanelScrollToKey =
    drilledWorkflow && isDrilledLineageDisplayed && displayedViewAddress
      ? displayedViewAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
        ? `draft:${runPanelWorkflowKey}`
        : displayedViewAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
          ? `run:${runPanelWorkflowKey}:${displayedViewAddress.runRef}`
          : null
      : null;

  const workflowFilterControls = (
    <div className="flex min-w-0 items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-2">
        <div className="shrink-0 text-xs text-description-fg">
          <MultiCheckboxDropdown
            id="workflow-state-filter"
            selectedValues={selectedWorkflowStates}
            onChange={setSelectedWorkflowStates}
            options={WORKFLOW_STATE_OPTIONS}
            placeholder="No States"
            buttonLabel={formatMultiFilterLabel(
              selectedWorkflowStates,
              ALL_WORKFLOW_STATES,
              "States",
              WORKFLOW_STATE_OPTIONS
            )}
            className="w-fit min-w-[96px]"
            dropdownMaxHeight="260px"
          />
        </div>

        <div className="shrink-0 text-xs text-description-fg">
          <MultiCheckboxDropdown
            id="workflow-schedule-filter"
            selectedValues={selectedScheduleStates}
            onChange={setSelectedScheduleStates}
            options={WORKFLOW_SCHEDULE_FILTER_OPTIONS}
            placeholder="No Schedules"
            buttonLabel={formatMultiFilterLabel(
              selectedScheduleStates,
              ALL_WORKFLOW_SCHEDULE_FILTERS,
              "Schedules",
              WORKFLOW_SCHEDULE_FILTER_OPTIONS
            )}
            className="w-fit min-w-[112px]"
            dropdownMaxHeight="260px"
          />
        </div>

        <div className="shrink-0 text-xs text-description-fg">
          <MultiCheckboxDropdown
            id="workflow-harness-filter"
            selectedValues={selectedWorkflowHarnesses}
            onChange={setSelectedWorkflowHarnesses}
            options={WORKFLOW_HARNESS_OPTIONS}
            placeholder="No Harnesses"
            buttonLabel={formatMultiFilterLabel(
              selectedWorkflowHarnesses,
              ALL_WORKFLOW_HARNESSES,
              "Harnesses",
              WORKFLOW_HARNESS_OPTIONS
            )}
            className="w-fit min-w-[116px]"
            dropdownMaxHeight="260px"
            dropdownMinWidth={170}
          />
        </div>

        <DateRangeFilterControls
          value={workflowDateFilter}
          onChange={setWorkflowDateFilter}
        />

        <button
          type="button"
          onClick={() => setFavoriteWorkflowsOnly((only) => !only)}
          title="Favorites only"
          aria-label="Favorites only"
          aria-pressed={favoriteWorkflowsOnly}
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border transition-colors ${
            favoriteWorkflowsOnly
              ? "border-focus-border bg-btn-bg text-favorite"
              : "border-btn-border bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
          }`}
        >
          <Icon
            name={
              favoriteWorkflowsOnly ? "codicon-star-full" : "codicon-star-empty"
            }
            className="text-xs"
          />
        </button>
      </div>

      <button
        type="button"
        onClick={resetWorkflowFilters}
        disabled={!filtersActive}
        title="Clear workflow filters"
        aria-label="Clear workflow filters"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-btn-border bg-btn-secondary-bg text-btn-secondary-fg transition-colors hover:bg-btn-secondary-hover disabled:cursor-default disabled:opacity-50 disabled:hover:bg-btn-secondary-bg"
      >
        <Icon name="clear-all" className="text-xxs" />
      </button>
    </div>
  );

  return (
    <div ref={containerRef} className={`relative min-w-0 ${className}`}>
      {/* Editing Mode */}
      {isEditing ? (
        <input
          ref={inputRef}
          type="text"
          aria-label="Edit workflow name"
          placeholder="Name your workflow..."
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={saveEdit}
          className={`workflow-name-edit-input w-full ${wfStatusSize.editInput} text-sm font-semibold bg-input-bg text-input-fg border border-focus-border rounded-sm outline-hidden`}
          style={{
            boxShadow: "0 0 0 1px var(--vscode-focusBorder)",
          }}
        />
      ) : (
        /* Display Mode - Split Button Style */
        /* eslint-disable-next-line jsx-a11y/no-static-element-interactions */
        <div
          {...workflowLongPressHandlers}
          onContextMenu={handleWorkflowContextMenu}
          className={`workflow-split-button flex border rounded-button overflow-hidden max-w-full sm:max-w-[600px] lg:max-w-none w-full min-w-0 transition-colors ${wfStatusSize.container} ${isDropdownOpen ? "border-cmd-active-border" : "border-cmd-border"}`}
        >
          {/* Main Button - Workflow Name */}
          <button
            ref={mergedMainButtonRef}
            type="button"
            onClick={startEditing}
            className={`workflow-button-main cy-dropdown-row flex-1 min-w-0 text-left overflow-hidden cursor-pointer transition-colors ${wfStatusSize.mainButton} bg-cmd-bg text-cmd-fg hover:bg-cmd-active-bg hover:text-cmd-active-fg`}
            title="Click to edit workflow name"
            aria-label="Edit workflow name"
          >
            <div className="flex items-center justify-between gap-2 overflow-hidden">
              {/* Workflow Name */}
              <span className="font-semibold text-sm truncate flex-1 min-w-0">
                {displayName}
              </span>

              {!isVeryNarrow && currentWorkflowHasActiveTerminal && (
                <span
                  className="shrink-0 w-4 flex items-center justify-center text-description-fg"
                  title="Terminal session is still running"
                  aria-label="Terminal session is still running"
                >
                  <Icon name="terminal" className="text-sm" />
                </span>
              )}

              {!isVeryNarrow && worktreeIndicator && (
                <span
                  className="shrink-0 w-4 flex items-center justify-center text-description-fg"
                  title={worktreeIndicator.title}
                  aria-label={worktreeIndicator.title}
                >
                  <Icon name="worktree-compact" className="text-sm" />
                </span>
              )}

              {/* Execution State */}
              {showExecutionBadge && (
                <ExecutionStateBadge
                  state={applyPauseRequest(
                    executionState,
                    displayedRunPauseRequested
                  )}
                  isNarrow={isNarrow}
                  unstarted={viewedRunUnstarted}
                  className="shrink-0"
                />
              )}
            </div>
          </button>

          {/* Run identity badge — third segment, only when the displayed
              lineage has more than one addressable target. A single-run
              lineage with no draft keeps exactly today's two-segment header. */}
          {runSegment && (
            <>
              <div
                className={`bg-cmd-bg text-cmd-fg ${wfStatusSize.separatorPy} shrink-0`}
              >
                <div className="w-px h-full bg-current opacity-40" />
              </div>
              <RunIdentityBadge
                label={runSegment.label}
                accessibleLabel={runSegment.accessibleLabel}
                isActive={
                  isDropdownOpen &&
                  !isDropdownClosing &&
                  dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS &&
                  isSameRunPanel(drilledWorkflow, runSegment.panel)
                }
                sizeClassName={wfStatusSize.triggerButton}
                onClick={(event) => {
                  dropdownOpenerRef.current = event.currentTarget;
                  handleOpenDisplayedRunPanel();
                }}
              />
            </>
          )}

          {/* Separator — mirrors VS Code's monaco-button-dropdown-separator */}
          <div
            className={`bg-cmd-bg text-cmd-fg ${wfStatusSize.separatorPy} shrink-0`}
          >
            <div className="w-px h-full bg-current opacity-40" />
          </div>

          {/* Dropdown Trigger */}
          <button
            type="button"
            onClick={(event) => {
              dropdownOpenerRef.current = event.currentTarget;
              toggleDropdown();
            }}
            aria-label={workflowCountTooltip}
            aria-haspopup="listbox"
            aria-expanded={isDropdownOpen}
            title={workflowCountTooltip}
            className={`workflow-button-dropdown cy-dropdown-row ${wfStatusSize.triggerButton} bg-cmd-bg text-cmd-fg flex items-center justify-center gap-1 transition-colors hover:bg-cmd-active-bg hover:text-cmd-active-fg ${isDropdownOpen ? "bg-cmd-active-bg text-cmd-active-fg cy-dropdown-row-selected" : ""}`}
          >
            {/* Pulsing dot: another loaded workflow is running */}
            {/* A running child of the active run is part of it, not another
              workflow, so it folds away like its row does. */}
            {withoutFoldedChildRuns(
              effectiveLoadedWorkflows.filter((w) =>
                isWorkflowRunning(w.executionState)
              )
            ).some((w) => w.id !== activeWorkflowId) && (
              <LiveDot title="Another workflow is running" />
            )}
            {recentWorkflows.length > 0 && (
              <span className="workflow-count-badge hidden sm:inline-flex items-center justify-center text-xxs font-semibold bg-badge-bg text-badge-fg rounded-full h-4 min-w-[16px] px-1 leading-none">
                {formatWorkflowCountBadge(recentWorkflows.length)}
              </span>
            )}
            <svg
              className="w-3 h-3"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M19 9l-7 7-7-7"
              />
            </svg>
          </button>
        </div>
      )}

      {/* Dropdown Menu */}
      <div
        ref={mergedDropdownRef}
        onTransitionEnd={handleDropdownTransitionEnd}
        className={`workflow-dropdown-menu cy-no-select fixed left-0 right-0 w-screen sm:right-auto bg-dropdown-bg border-x-0 sm:border-x border-t-0 border-b border-dropdown-border sm:rounded-b shadow-lg z-panel overflow-clip flex flex-col transition-[opacity,clip-path,visibility] ${dropdownRevealed ? "duration-250 ease-out opacity-100 visible" : "duration-220 ease-in opacity-0 invisible pointer-events-none"}`}
        style={{
          top: dropdownTop,
          left: !isMobile && dropdownWidth !== null ? dropdownLeft : undefined,
          width:
            !isMobile && dropdownWidth !== null ? dropdownWidth : undefined,
          bottom: 0,
          clipPath: dropdownRevealed ? "inset(0 0 0 0)" : "inset(0 0 100% 0)",
        }}
      >
        {/* The workflow list stays mounted as the run panel's underlying
            surface. A row drill-in slides the run panel over it like a drawer,
            so neither direction leaves a blank dropdown frame. `isolate`
            confines anything positioned inside the list to the list's own
            stacking context, so none of it can paint over the run panel. */}
        <div className="relative flex flex-1 min-h-0 flex-col overflow-clip">
          <div
            className={`isolate flex h-full min-h-0 flex-col ${
              isWorkflowListCovered ? "pointer-events-none" : ""
            }`}
            aria-hidden={isWorkflowListCovered}
          >
            <WorkflowList
              rows={workflowListRows}
              scheduledWorkflows={scheduledWorkflows}
              currentAddress={displayedViewAddress}
              activeWorkflowId={activeWorkflowId}
              runningHasActiveTerminal={workflowHasActiveTerminal}
              recentHasActiveTerminal={recentWorkflowHasActiveTerminal}
              onSelectRecent={handleSelectWorkflow}
              onSwitchRunning={handleSwitchWorkflow}
              onPauseRunning={handlePauseWorkflow}
              onCancelPauseRunning={handleCancelPauseWorkflow}
              onResumeRunning={handleResumeWorkflow}
              onStopRunning={handleStopWorkflow}
              onRemove={handleRemoveWorkflow}
              onToggleFavorite={handleToggleFavorite}
              onEditSchedule={handleEditSchedule}
              onOpenContextMenu={openWorkflowContextMenu}
              onDrillIntoRuns={handleDrillIntoRuns}
              tier={dropdownRowTier}
              onClose={closeDropdown}
              searchValue={workflowSearch}
              onSearchChange={setWorkflowSearch}
              filtersOpen={filtersOpen}
              filtersActive={filtersActive}
              onToggleFilters={handleToggleFilters}
              filterControls={workflowFilterControls}
              isFiltering={isFilteringWorkflows}
              isLoadingRecent={!recentWorkflowsLoaded}
              onNewWorkflow={() => {
                setActiveWorkflowWorkingFilePath(null);
                startNewBlankWorkflow(vscode);
                closeDropdown();
              }}
            />
          </div>
          {dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS && drilledWorkflow ? (
            <div
              className={`absolute inset-0 flex min-h-0 flex-col bg-dropdown-bg ${runDrawerClassName} ${
                scheduleTarget ? "pointer-events-none" : ""
              }`}
              aria-hidden={isRunPanelLeaving || !!scheduleTarget}
              onAnimationEnd={handleRunPanelAnimationEnd}
            >
              <RunPanel
                workflowKey={runPanelWorkflowKey ?? drilledWorkflow.workflowKey}
                workflowName={drilledWorkflow.workflowName}
                rows={runPanelRows}
                isLoading={runPanelIsLoading}
                loadError={runPanelLoadError}
                tier={dropdownRowTier}
                displayedAddress={displayedViewAddress}
                isViewingHistory={isViewingHistory}
                executionRunRef={runPanelExecutionRunRef}
                isFavorite={drilledRecentEntry?.isFavorite}
                schedule={drilledRecentEntry?.schedule}
                scheduleNextRunAt={drilledRecentEntry?.scheduleNextRunAt}
                scheduleLastMissedAt={drilledRecentEntry?.scheduleLastMissedAt}
                scheduleOnOtherHost={drilledRecentEntry?.scheduleOnOtherHost}
                draftDirectory={drilledRecentEntry?.runNav?.draftDirectory}
                confirmDeleteOperations={globalSettings.confirmDeleteOperations}
                onBack={handleBackToWorkflowList}
                onClose={closeDropdown}
                onSelectRow={handleSelectRunPanelRow}
                onOpenContextMenu={
                  drilledTestRuns ? undefined : openWorkflowContextMenu
                }
                formatRunLabel={drilledTestRuns ? testRunCrumbLabel : undefined}
                emptyLabel={
                  drilledTestRuns
                    ? INLINE_PROJECTION_UI_TEXT.TEST_RUNS_EMPTY
                    : undefined
                }
                onDeleteRun={handleDeleteRunPanelRow}
                onDeleteAllRuns={handleDeleteAllRunsInPanel}
                scrollToKey={runPanelScrollToKey}
              />
            </div>
          ) : null}
          {scheduleTarget ? (
            <div
              className={`absolute inset-0 flex min-h-0 flex-col bg-dropdown-bg ${scheduleDrawerClassName}`}
              aria-hidden={isSchedulePanelLeaving}
              onAnimationEnd={handleSchedulePanelAnimationEnd}
            >
              <SchedulePanel
                key={scheduleTarget.target.address.workflowKey}
                address={scheduleTarget.target.address}
                workflowName={scheduleTarget.target.workflowName}
                schedule={scheduleTarget.target.schedule}
                scheduleLastMissedAt={
                  scheduleTarget.target.scheduleLastMissedAt
                }
                scheduleOnOtherHost={scheduleTarget.target.scheduleOnOtherHost}
                backLabel={
                  dropdownView === WORKFLOW_DROPDOWN_VIEWS.RUNS
                    ? WORKFLOW_SCHEDULE_LABELS.backToRuns
                    : WORKFLOW_SCHEDULE_LABELS.backToWorkflows
                }
                onBack={handleBackFromSchedule}
                onClose={closeDropdown}
              />
            </div>
          ) : null}
        </div>
      </div>

      {/* Delete workflow history confirmation modal */}
      {workflowContextMenuPortal}
      <ConfirmDeleteOperationModal
        isOpen={pendingDelete !== null}
        onCancel={handleRemoveWorkflowCancel}
        onConfirm={handleRemoveWorkflowConfirm}
        title={
          pendingDelete?.scope === WORKFLOW_DELETE_SCOPES.RUN
            ? "Delete Run"
            : "Delete Workflow"
        }
        message={
          pendingDelete?.scope === WORKFLOW_DELETE_SCOPES.RUN
            ? `Delete ${pendingDeleteRunLabel}?`
            : `Delete "${pendingDeleteName}" and all of its runs?`
        }
        detail={RECENTLY_DELETED_DETAIL}
      />
    </div>
  );
};
