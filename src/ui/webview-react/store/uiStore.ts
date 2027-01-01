import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { webviewRawStorage } from "@utils/webviewStateStorage";
import { selectToastLevel } from "@store/settingsStore";
import type {
  WorkflowSummary,
  HarnessId,
  ExecutionState,
  WorkflowFileFormat,
  SettingWriteScope,
} from "../types/messages";
import { EXECUTION_STATES, type FooterPicker } from "../types/messages";
import { DRAWER_PAGES, type DrawerPage } from "../types/drawerPages";
import { isExecutionFinished } from "../utils/status";
import type {
  OutputTab,
  PickerShortcutTarget,
  RunDefinitionChange,
  TemplateVariableType,
  TemplateVariableDefaultSource,
  WorkflowListSection,
} from "@root/types/DashboardConstants";
import {
  OUTPUT_SUBAGENT_SCOPES,
  type OutputSubagentScope,
  INLINE_FRAME_MODES,
  PICKER_SHORTCUT_BINDINGS,
  SETTING_SCOPES,
  TEMPLATE_VARIABLE_DEFAULT_SOURCES,
} from "@root/types/DashboardConstants";
import type {
  OptionalOutputAttempt,
  OutputExecutionTarget,
  WorkflowOutputHistory,
} from "@root/types/OutputHistoryTypes";
import type { ChildRunAddress, RunAddress } from "@root/types/SubWorkflowTypes";
import { isSameRunAddress } from "@root/utils/ChildRunIdentity";
import { childPathKey } from "@root/utils/ChildRunSelector";
import { shownRunAddressOfView } from "@utils/inlineAddressNavigation";
import type {
  HistorySearchCountState,
  HistorySearchIndexState,
  HistorySearchFilters,
  HistorySearchResult,
  RunSummary,
} from "@root/types/WorkflowTimelineTypes";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import type {
  WorkflowViewAddress,
  WorkflowRunAddress,
  WorkflowRunNavigationSummary,
  WorkflowKey,
  WorkflowTokenTotals,
  WorktreeRunProjection,
  WorkspaceWorktreeOwnership,
  WorkflowSchedule,
  WorkflowLineageViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  CreateWorkflowVariantRequest,
  InlineProjectionCommitFailedMessage,
  InlineProjectionReadOnlyState,
  InlineProjectionViewFrame,
  TemplateCatalogItem,
  ChildRunRowData,
  StepChildRunEntry,
  RunViewLoadedMessage,
} from "@root/types/WebviewMessageTypes";
import type { RunWarning } from "@root/types/CtrlYokeTypes";
import type { SaveWorkflowBundlePreview } from "../types/messages";
import type { RunImportPreview } from "@root/types/RunImportPreviewTypes";
import type { WorkspaceEntrySort } from "@root/types/HostedWorkspaceViewerTypes";
import { DEFAULT_WORKSPACE_ENTRY_SORT } from "@root/types/HostedWorkspaceViewerTypes";
import {
  areWorkflowAddressesEqual,
  isRunShown,
  topInlineFrameMode,
  workflowViewAddressKey,
} from "@utils/viewAddress";
import {
  isChildRunChangesKeyUnder,
  rootRunOfViewAddress,
} from "@utils/childRunChangesKey";
import { isWorkflowRunning } from "@utils/status";
import {
  DEFAULT_DESKTOP_SIZES,
  DEFAULT_MOBILE_SIZES,
  TOAST_QUEUE_LIMIT,
} from "../constants";
import {
  USER_FEEDBACK_SEVERITY,
  meetsToastLevel,
  type UserFeedbackSeverity,
  HISTORY_EVENT_KINDS,
  HISTORY_SEARCH_COUNT_STATES,
  OUTPUT_SCROLL_TARGET_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type DashboardHostCapability,
} from "@root/types/DashboardConstants";
import {
  ALL_WORKFLOW_HARNESSES,
  ALL_WORKFLOW_STATES,
  DEFAULT_DATE_RANGE_FILTER,
  getDateEndMs,
  getDateStartMs,
  isDateRangeFilterActive,
  type DateRangeFilter,
} from "@utils/dateRangeFilter";
import { isMultiFilterActive } from "@utils/filterLabels";
import { eventKeyOfHiddenStub } from "@utils/hiddenEventKeys";
import { isAttemptKeyOfTarget } from "@utils/outputAttemptKeys";

let runViewRequestSequence = 0;
let toastSequence = 0;

/**
 * The addressed-view fields `setDisplayedRunView` writes, snapshotted before an
 * optimistic run-view request so it can be undone. Mirrors that action's write
 * set exactly — a field added there must be added here, or a failed navigation
 * leaves it stranded on the workflow that never loaded.
 */
export interface RunViewLoadRollback {
  displayedViewAddress: WorkflowViewAddress | null;
  displayedRunDirectory: string | null;
  runSummaries: RunSummary[];
  executionRunRef: string | null;
  displayedDefinitionRevision: number | null;
  displayedDescriptorRevision: number | null;
  pendingRewind: {
    fromStepIndex: number;
    baseDefinitionRevision: number;
  } | null;
  isViewingHistory: boolean;
  viewedLineageIsSystemGenerated: boolean;
  /**
   * Per-shown-run data `requestRunViewLoad` drops when the address changes (it
   * belongs to the run being left), so a rollback that restores the address
   * restores these with it.
   */
  childRunRows: ChildRunRowData[];
  /** Warnings the run on screen finished with; replaced by every `RUN_VIEW_LOADED`. */
  runWarnings: RunWarning[];
  resolvedWorkflowSources: NonNullable<
    RunViewLoadedMessage["resolvedWorkflowSources"]
  >;
  shownRunSummary: RunSummary | null;
  shownRunBoundLive: boolean;
}

export interface ToastItem {
  id: string;
  message: string;
  detail?: string;
  action?: {
    label: string;
    onClick: () => void;
  };
  severity: UserFeedbackSeverity;
  createdAt: number;
  dedupeKey?: string;
}

export interface HarnessDetectionRetryResult {
  requestId: string;
  success: boolean;
  /** On success: every harness whose CLI answered the re-detection. */
  availableHarnesses?: HarnessId[];
  error?: string;
}

export type ToastInput = Omit<ToastItem, "id" | "createdAt"> &
  Partial<Pick<ToastItem, "id" | "createdAt">>;

export interface ToastOptions {
  detail?: string;
  action?: ToastItem["action"];
  dedupeKey?: string;
}

/** Patch or prepend one `RunSummary` while preserving client-side `importedFrom`. */
function mergeRunSummaryEntry(
  summaries: RunSummary[],
  summary: RunSummary
): RunSummary[] {
  const existingIndex = summaries.findIndex(
    (entry) => entry.runRef === summary.runRef
  );
  if (existingIndex >= 0) {
    const existing = summaries[existingIndex];
    const merged: RunSummary =
      summary.importedFrom === undefined && existing.importedFrom !== undefined
        ? { ...summary, importedFrom: existing.importedFrom }
        : summary;
    return summaries.map((entry, idx) =>
      idx === existingIndex ? merged : entry
    );
  }
  return [summary, ...summaries];
}

/**
 * Rebuild the observed-running ledger (see {@link UiState.observedRunningWorkflowIds})
 * from the authoritative live workflow list.
 *
 * Admission requires an observation of RUNNING/PAUSING; a PAUSED observation
 * neither admits nor evicts, which is the whole point — a pause is still the
 * run you started, but a run merely *loaded* while already paused on disk was
 * never executed here and must not be treated as such. Ids absent from
 * `workflows` are pruned, keeping the ledger a strict subset of the live list
 * so a retired instance can never resurrect its admission.
 *
 * Returns `previous` unchanged when nothing moved, so subscribers selecting
 * the ledger don't re-render on every summary update.
 */
function reconcileObservedRunning(
  previous: Set<string>,
  workflows: WorkflowSummary[]
): Set<string> {
  const next = new Set<string>();
  for (const workflow of workflows) {
    if (isExecutionFinished(workflow.executionState)) {
      continue;
    }
    if (
      isWorkflowRunning(workflow.executionState) ||
      previous.has(workflow.id)
    ) {
      next.add(workflow.id);
    }
  }
  if (
    next.size === previous.size &&
    [...next].every((id) => previous.has(id))
  ) {
    return previous;
  }
  return next;
}

/**
 * Descriptor revisions are monotonic per lineage, so when a message targets the
 * address already displayed, a lower incoming value is always a stale read that
 * raced a descriptor transaction (e.g. an identity built between a rewind's
 * run-file write and its descriptor commit). Keep the newer knowledge; a
 * different address adopts the incoming value verbatim. Definition revisions
 * must NOT get this treatment — a discarded continuation legitimately restores
 * an older definition head.
 */
/**
 * The identity of one inline-projection frame across re-publishes: its
 * address once it has one, else its depth (an uncommitted frame under an
 * unaddressed workflow). A frame keeps its key until it is closed, except that
 * `markInlineFramesCommitted` rekeys a frame whose pending address became real.
 */
export function inlineFrameEpochKey(
  frame: Pick<InlineProjectionViewFrame, "depth" | "address" | "mode">
): string {
  // A frame that moves from its definition to its run (the step launched) is a
  // new epoch: the run's content replaces the projection's.
  const mode = frame.mode === INLINE_FRAME_MODES.RUN ? ":run" : "";
  return frame.address
    ? `${workflowViewAddressKey(frame.address)}${mode}`
    : `inline-unaddressed:${frame.depth}`;
}

/**
 * What leaving a view does to the child changes state. The dialog and the
 * loaded histories belong to the run tree on screen: another address closes
 * the dialog, and histories of other trees are dropped.
 */
function childChangesPatchForAddress(
  state: Pick<UiState, "displayedViewAddress" | "childChangeHistories">,
  next: WorkflowViewAddress | null
): Pick<UiState, "childChangesDialog" | "childChangeHistories"> | undefined {
  if (areWorkflowAddressesEqual(state.displayedViewAddress, next)) {
    return undefined;
  }
  const root = rootRunOfViewAddress(next);
  return {
    childChangesDialog: null,
    childChangeHistories: Object.fromEntries(
      Object.entries(state.childChangeHistories).filter(
        ([key]) => root !== undefined && isChildRunChangesKeyUnder(key, root)
      )
    ),
  };
}

function mergeDescriptorRevision(
  state: {
    displayedViewAddress: WorkflowViewAddress | null;
    displayedDescriptorRevision: number | null;
  },
  address: WorkflowViewAddress,
  incoming: number | null
): number | null {
  if (
    incoming !== null &&
    state.displayedDescriptorRevision !== null &&
    areWorkflowAddressesEqual(address, state.displayedViewAddress)
  ) {
    return Math.max(incoming, state.displayedDescriptorRevision);
  }
  return incoming;
}

/**
 * Run summaries are lineage-owned even while FILE_SELECTED/SESSION_RESTORED
 * temporarily clear the displayed address. Use the summaries' own stable
 * workflowKey to prevent a later identity for another lineage from adopting
 * that stale run-navigation state.
 */
function areRunSummariesForLineage(
  summaries: RunSummary[],
  address: WorkflowViewAddress
): boolean {
  return summaries.every(
    (summary) => summary.workflowKey === address.workflowKey
  );
}

/**
 * A single template variable — name plus optional UI metadata.
 * Mirrors TemplateVariable in TemplateManager.ts.
 */
export interface TemplateVariable {
  name: string;
  type?: TemplateVariableType;
  /** For a model variable: the harness variable whose models it offers. */
  harness?: string;
  fileFilter?: string[];
  options?: string[];
  autoFillFilename?: boolean;
  description?: string;
  default?: string;
  authoredDefault?: string;
  defaultSource?: TemplateVariableDefaultSource;
  multiline?: boolean;
  /** When true, workflow creation requires a non-blank value for this variable */
  required?: boolean;
  /** When true, an explicitly blank value is preserved during substitution. */
  allowEmpty?: boolean;
}

/**
 * Template information for new workflow modal
 */
export type TemplateInfo = Omit<TemplateCatalogItem, "variables"> & {
  variables?: TemplateVariable[];
};

/**
 * Data for the Save Workflow dialog
 */
export interface SaveWorkflowDialogData {
  requestId: string;
  address: WorkflowViewAddress;
  title: string;
  subtitle?: string;
  defaultPath: string;
  defaultFormat: WorkflowFileFormat;
}

export interface RunExportDialogData {
  requestId: string;
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  workflowName: string;
  defaultPath: string;
  continuable: boolean;
  hasBookmarks: boolean;
  changedFiles: string[];
  exporting?: boolean;
  result?: {
    bundleDir: string;
    eventCount: number;
    continuable: boolean;
    changedFiles: string[];
    redaction: {
      removedCount: number;
      byRule: Record<string, number>;
      byFile?: Record<string, number>;
    };
    externalPaths: string[];
    warnings: string[];
  };
  error?: string;
}

export interface RunImportDialogData {
  requestId: string;
  bundleDir: string;
  preview?: RunImportPreview;
  importing?: boolean;
  error?: string;
}

export interface DuplicateWorkflowDialogData {
  source: WorkflowViewAddress;
  workflowName: string;
  invoker: HTMLElement | null;
}

export type DuplicateWorkflowRequest = Omit<
  CreateWorkflowVariantRequest,
  "type"
>;

/** Transient, request-addressed save-path preflight state. */
export interface SavePathCheck {
  requestId: string;
  path: string;
  address: WorkflowViewAddress;
  exists: boolean;
  bundlePreview?: SaveWorkflowBundlePreview;
  planChanged?: boolean;
  error?: string;
  checking: boolean;
}

/**
 * A request to open the web-native FileBrowserModal. Only used in standalone
 * (hosted browser) mode — see MODAL_FILE_BROWSER_PLAN.md. `onSelect` is a
 * plain in-memory callback: the web path never round-trips through the
 * extension host, unlike `templateFileSelection` below.
 */
export interface FileBrowserRequest {
  mode: "file" | "directory";
  /** Globs; file mode only. Folders always stay navigable regardless of filter. */
  fileFilter?: string[];
  /** Workspace-relative; defaults to "" (workspace root). */
  initialPath?: string;
  title?: string;
  onSelect: (path: string) => void;
}

/**
 * Recent workflow entry
 */
export interface RecentWorkflow {
  address: WorkflowViewAddress;
  /** Directory containing the definition and timeline for the primary address. */
  runDirectory?: string;
  workflowName: string;
  executionState: string;
  lastModifiedAt?: number;
  startedAt?: number;
  isFavorite?: boolean;
  /** A favorite's source file, when it still exists (see `RecentWorkflowEntry`). */
  originalFile?: string;
  totalSteps?: number;
  harness?: HarnessId;
  /** The primary address is a run prepared but never executed. */
  unstarted?: boolean;
  runNav?: WorkflowRunNavigationSummary;
  tokenTotals?: WorkflowTokenTotals;
  /** Primary run's pause-aware run time, once its clock has stopped. */
  activeExecutionMs?: number;
  worktree?: Pick<WorktreeRunProjection, "branchName" | "worktreePath">;
  schedule?: WorkflowSchedule;
  scheduleNextRunAt?: number;
  scheduleLastMissedAt?: number;
  scheduleOnOtherHost?: boolean;
}

/** Panel size snapshot for the desktop layout (steps/settings/editor in px; output as %). */
export interface DesktopPanelSizes {
  steps: number;
  output: number;
  editor: number;
  settings: number;
}

/** Panel size snapshot for the mobile layout (editor in px; output as %). */
export interface MobilePanelSizes {
  output: number;
  editor: number;
}

export type OutputScrollTarget =
  | {
      kind: typeof OUTPUT_SCROLL_TARGET_KINDS.ROW;
      rowKey: string;
      viewportOffsetPx: number;
    }
  | { kind: typeof OUTPUT_SCROLL_TARGET_KINDS.BOTTOM };

export interface OutputFilterEntry {
  /** Steps hidden as a whole, attempts that do not exist yet included. */
  hiddenTargetKeys: readonly string[];
  /**
   * Single hidden attempts. A step has its key in one of these two lists,
   * never both.
   */
  hiddenAttemptKeys: readonly string[];
  /** When each key of the two lists above was hidden. */
  hiddenAtMs: Readonly<Record<string, number>>;
  subagentScope: OutputSubagentScope;
  hiddenSubagentKeys: readonly string[];
  hiddenChildOutputKeys: readonly string[];
  /** Events hidden one at a time, by `outputEventKey`. */
  hiddenEventKeys: readonly string[];
  expandedHiddenRunKeys: readonly string[];
}

const EMPTY_OUTPUT_FILTER: OutputFilterEntry = {
  hiddenTargetKeys: [],
  hiddenAttemptKeys: [],
  hiddenAtMs: {},
  subagentScope: OUTPUT_SUBAGENT_SCOPES.ALL,
  hiddenSubagentKeys: [],
  hiddenChildOutputKeys: [],
  hiddenEventKeys: [],
  expandedHiddenRunKeys: [],
};

export function getOutputFilterEntry(
  filters: Readonly<Record<string, OutputFilterEntry>>,
  address: string
): OutputFilterEntry {
  return filters[address] ?? EMPTY_OUTPUT_FILTER;
}

function hasHiddenSteps(entry: OutputFilterEntry): boolean {
  return (
    entry.hiddenTargetKeys.length > 0 || entry.hiddenAttemptKeys.length > 0
  );
}

/**
 * Whether any per-address dimension filters rows (the header badge and pill).
 * Expanded stubs only reveal rows, so they do not count.
 */
export function hasActiveOutputFilters(entry: OutputFilterEntry): boolean {
  return (
    hasHiddenSteps(entry) ||
    entry.subagentScope !== OUTPUT_SUBAGENT_SCOPES.ALL ||
    entry.hiddenSubagentKeys.length > 0 ||
    entry.hiddenChildOutputKeys.length > 0 ||
    entry.hiddenEventKeys.length > 0
  );
}

/**
 * How many filter dimensions are active: hidden steps or attempts, subagent
 * scope, hidden subagents, hidden child outputs, single hidden events, and the kind
 * setting (`hiddenKindCount`, passed in because it is not per address) as one
 * each. Expanded stubs are not a filter and never count.
 */
export function countActiveOutputFilterDimensions(
  entry: OutputFilterEntry,
  hiddenKindCount = 0
): number {
  return [
    hasHiddenSteps(entry),
    entry.subagentScope !== OUTPUT_SUBAGENT_SCOPES.ALL,
    entry.hiddenSubagentKeys.length > 0,
    entry.hiddenChildOutputKeys.length > 0,
    entry.hiddenEventKeys.length > 0,
    hiddenKindCount > 0,
  ].filter(Boolean).length;
}

function withOutputFilter(
  state: Pick<UiState, "outputFilters" | "outputFilterVersion">,
  address: string,
  patch: Partial<OutputFilterEntry>
): Pick<UiState, "outputFilters" | "outputFilterVersion"> {
  const current = getOutputFilterEntry(state.outputFilters, address);
  const entry = { ...current, ...patch };
  if (patch.hiddenTargetKeys || patch.hiddenAttemptKeys) {
    const now = Date.now();
    // A patch may seed the time of a key it adds (`patch.hiddenAtMs`).
    const knownTimes = { ...current.hiddenAtMs, ...patch.hiddenAtMs };
    entry.hiddenAtMs = Object.fromEntries(
      [...entry.hiddenTargetKeys, ...entry.hiddenAttemptKeys].map((key) => [
        key,
        knownTimes[key] ?? now,
      ])
    );
  }
  return {
    // Expanded stub keys alone still keep the entry: a kind filter (a setting,
    // not part of the entry) can be what made those stubs.
    outputFilters:
      hasActiveOutputFilters(entry) || entry.expandedHiddenRunKeys.length > 0
        ? { [address]: entry }
        : {},
    outputFilterVersion: state.outputFilterVersion + 1,
  };
}

/**
 * The patch for a step-level hide, show or solo: the new step keys, with the
 * single attempts of every step in `affectedTargetKeys` forgotten.
 */
function stepFilterPatch(
  entry: OutputFilterEntry,
  hiddenTargetKeys: readonly string[],
  affectedTargetKeys: readonly string[]
): Partial<OutputFilterEntry> {
  return {
    hiddenTargetKeys,
    hiddenAttemptKeys: entry.hiddenAttemptKeys.filter(
      (attemptKey) =>
        !affectedTargetKeys.some((targetKey) =>
          isAttemptKeyOfTarget(attemptKey, targetKey)
        )
    ),
  };
}

function updateFilterKeys(
  current: readonly string[],
  keys: readonly string[],
  hidden: boolean
): readonly string[] {
  return hidden
    ? [...new Set([...current, ...keys])]
    : current.filter((key) => !keys.includes(key));
}

/**
 * Ask the workflow properties panel to show one workflow variable's row (the
 * prompt editor's Ctrl+click on `{{name}}` and its "add to vars" quick fix).
 * `nonce` makes a repeat request for the same name observable.
 */
export interface GlobalSettingsRevealRequest {
  /** A `SETTINGS_CATALOG` id, matched against `data-settings-search-id`. */
  id: string;
  page?: DrawerPage;
  nonce: number;
}

export interface WorkflowVariableRevealRequest {
  name: string;
  nonce: number;
}

/**
 * An Alt/Alt+Shift picker shortcut press (see usePickerShortcutKeyHandler).
 * The picker for `target` claims it: the first press opens and focuses it, a
 * repeat press while it has focus moves to the next option. `issuedAt` lets a
 * picker that mounts in response (the workflow properties panel expanding)
 * still claim it, within PICKER_SHORTCUT_REQUEST_TTL_MS.
 */
export interface PickerShortcutRequest {
  target: PickerShortcutTarget;
  nonce: number;
  issuedAt: number;
}

export type PendingOutputFindRequest = OptionalOutputAttempt & {
  query: string;
  preferredTarget?: OutputExecutionTarget;
};

/** A clicked history search result, waiting for its run to load. */
export type PendingHistorySearchNavigation = OptionalOutputAttempt & {
  address: Extract<WorkflowViewAddress, { kind: "run" }>;
  findQuery: string;
  target: OutputExecutionTarget;
};

export const ALL_HISTORY_EVENT_KINDS = Object.values(
  HISTORY_EVENT_KINDS
) as HistoryEventKind[];

export interface HistorySearchFilterState {
  eventKinds: HistoryEventKind[];
  harnesses: string[];
  executionStates: string[];
  pathContains: string;
  dateRange: DateRangeFilter;
  workflowOnly: boolean;
}

export const DEFAULT_HISTORY_SEARCH_FILTERS = {
  eventKinds: ALL_HISTORY_EVENT_KINDS,
  harnesses: ALL_WORKFLOW_HARNESSES,
  executionStates: ALL_WORKFLOW_STATES,
  pathContains: "",
  dateRange: { ...DEFAULT_DATE_RANGE_FILTER },
  workflowOnly: false,
} satisfies HistorySearchFilterState;

export function createDefaultHistorySearchFilters(): HistorySearchFilterState {
  return {
    eventKinds: [...DEFAULT_HISTORY_SEARCH_FILTERS.eventKinds],
    harnesses: [...DEFAULT_HISTORY_SEARCH_FILTERS.harnesses],
    executionStates: [...DEFAULT_HISTORY_SEARCH_FILTERS.executionStates],
    pathContains: DEFAULT_HISTORY_SEARCH_FILTERS.pathContains,
    dateRange: { ...DEFAULT_HISTORY_SEARCH_FILTERS.dateRange },
    workflowOnly: DEFAULT_HISTORY_SEARCH_FILTERS.workflowOnly,
  };
}

export function getHistorySearchActiveFilterCount(
  filters: HistorySearchFilterState
): number {
  return [
    isMultiFilterActive(filters.eventKinds, ALL_HISTORY_EVENT_KINDS),
    isMultiFilterActive(filters.harnesses, ALL_WORKFLOW_HARNESSES),
    isMultiFilterActive(filters.executionStates, ALL_WORKFLOW_STATES),
    filters.pathContains.trim().length > 0,
    isDateRangeFilterActive(filters.dateRange),
    filters.workflowOnly,
  ].filter(Boolean).length;
}

export function toHistorySearchFilters(
  filters: HistorySearchFilterState,
  workflowKey?: WorkflowKey
): HistorySearchFilters {
  const since = getDateStartMs(filters.dateRange.from);
  const until = getDateEndMs(filters.dateRange.to);

  return {
    // A full selection is not a narrowing, so it is omitted from the payload
    // entirely. This matters most for `harnesses`: the backend excludes
    // unattributed documents whenever a harness filter is present, and status
    // messages and script/pre-condition/end-condition output legitimately have
    // no harness. Sending the complete list would silently hide every one of
    // those rows with no filter actually turned on.
    ...(filters.eventKinds.length < ALL_HISTORY_EVENT_KINDS.length
      ? { eventKinds: filters.eventKinds }
      : {}),
    ...(filters.harnesses.length < ALL_WORKFLOW_HARNESSES.length
      ? { harnesses: filters.harnesses }
      : {}),
    ...(filters.executionStates.length < ALL_WORKFLOW_STATES.length
      ? { executionStates: filters.executionStates }
      : {}),
    ...(filters.pathContains.trim()
      ? { pathContains: filters.pathContains.trim() }
      : {}),
    ...(since !== null ? { since } : {}),
    ...(until !== null ? { until } : {}),
    ...(filters.workflowOnly && workflowKey
      ? { workflowKeys: [workflowKey] }
      : {}),
  };
}

export function areOutputScrollTargetsEqual(
  left: OutputScrollTarget | undefined,
  right: OutputScrollTarget | undefined
): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right || left.kind !== right.kind) {
    return false;
  }
  if (left.kind === OUTPUT_SCROLL_TARGET_KINDS.BOTTOM) {
    return true;
  }
  if (right.kind === OUTPUT_SCROLL_TARGET_KINDS.BOTTOM) {
    return false;
  }

  return (
    left.rowKey === right.rowKey &&
    Math.abs(left.viewportOffsetPx - right.viewportOffsetPx) < 0.5
  );
}

/**
 * UI state - Layout, visibility, and modal states
 */
interface UiState {
  /** Optional host-native actions advertised by the INIT message. */
  hostCapabilities: DashboardHostCapability[];
  // Dropdown hide feature — persisted to vscode state
  hiddenDropdownOptions: Record<string, string[]>; // namespace → hidden value[]
  /**
   * namespace → values the user unhid. Overrides an option's hidden-by-default
   * flag (a model the harness hides); see `resolveHiddenDropdownValues`.
   */
  shownDropdownOptions: Record<string, string[]>;
  // Section collapse states
  stepsCollapsed: boolean;
  /** Pinned workflow-dropdown sections the user collapsed to their header. */
  collapsedWorkflowListSections: WorkflowListSection[];
  finalStepFooterExpanded: boolean;
  /**
   * The attempt lists the user opened in the steps panel, by
   * `getAttemptListKey`. In the store so a list stays open when its row
   * remounts. Not persisted.
   */
  expandedAttemptListKeys: ReadonlySet<string>;
  outputCollapsed: boolean;
  editorCollapsed: boolean;

  // Diff display — when true all TextDiffView instances render collapsed (summary only),
  // keeping the DOM lean for runs with many large file edits.
  diffsCollapsed: boolean;
  // Monotonic counter bumped on every "expand all" / "collapse all" action.
  // TextDiffView includes this in its useEffect deps so the effect fires even when
  // diffsCollapsed doesn't change (e.g. user manually collapsed one diff while
  // diffsCollapsed was already false, then presses "Expand all" again).
  diffResetVersion: number;

  // Separate persisted preference for the undo/redo dialog's expand/collapse state.
  // Kept independent from diffsCollapsed so users can configure each independently.
  undoDialogDiffsCollapsed: boolean;

  // Persisted panel sizes — restored to useRef on mount, written back on resize
  lastDesktopSizes: DesktopPanelSizes;
  lastMobileSizes: MobilePanelSizes;

  // Drawer state
  promptPropertiesDrawerOpen: boolean;
  /** Last tab viewed in the step properties drawer; persisted so reopening restores it. */
  promptPropertiesActivePage: DrawerPage;
  /**
   * Last tab viewed in the workflow properties panel; persisted so the panel
   * restores it after unmounting (it unmounts when shown as a narrow-layout drawer).
   */
  workflowPropertiesActivePage: DrawerPage;

  // Settings panel collapse
  settingsCollapsed: boolean;

  // Output panel state
  outputScrollTargets: Record<string, OutputScrollTarget>; // transient per-workflow output scroll memory
  outputFilters: Record<string, OutputFilterEntry>;
  outputFilterVersion: number;
  /**
   * The kind filter the user just chose and the settings broadcast has not
   * echoed back yet (`useOutputEventKindFilter`). Null means "read the setting".
   * Never persisted.
   */
  outputHiddenKindsDraft: HistoryEventKind[] | null;
  /** Last effective kind-filter key seen by `syncOutputEventKindsKey`; null before the first. */
  outputEventKindsKey: string | null;
  pendingFindRequest: PendingOutputFindRequest | null;
  /**
   * Bumped by a user gesture that starts a blank workflow (see
   * `startNewBlankWorkflow`), so `WorkflowSwitcher` enters name editing inside
   * that same gesture. iOS raises the on-screen keyboard only for a focus()
   * made during a user gesture; waiting for the backend's new-workflow
   * snapshot leaves the field focused with no keyboard. 0 = never requested.
   */
  newWorkflowNamingRequest: number;

  /**
   * Focus mode (transient, not persisted): the output and step editor fill the
   * window, and the header, side panels and mobile footer are hidden. Toggled
   * from the output header; Escape outside the step editor leaves it.
   */
  focusModeOpen: boolean;

  // History search drawer state (transient, not persisted)
  isHistorySearchOpen: boolean;
  /**
   * Sparse listing indexed by absolute result position: a hole is a row the
   * client has not fetched yet, which the virtualized list renders as a
   * placeholder. Pages arrive by offset rather than in sequence, so a scroll
   * that lands near the end of a large result set loads only that window.
   */
  historySearchResults: (HistorySearchResult | undefined)[];
  historySearchQuery: string;
  /** Request scope whose asynchronous history-search pages may update this listing. */
  historySearchListingId: string | null;
  historySearchDeep: boolean;
  historySearchRegex: boolean;
  historySearchError: string | null;
  /**
   * Set only while the first page of a query is outstanding. There is no
   * counterpart for later pages: those replace individual placeholder rows,
   * which carry their own pending affordance.
   */
  historySearchLoading: boolean;
  historySearchTotalCount: number;
  /**
   * Whether `historySearchTotalCount` is the true match count or a lower
   * bound that can still grow as more pages are requested (early-terminated
   * scan — see `HistorySearchResponse.countState`). `"exact"` by default so a
   * fresh/empty listing never falsely appears open-ended.
   */
  historySearchCountState: HistorySearchCountState;
  historySearchIndexState: HistorySearchIndexState;
  /** Set only while a search is blocked on a full search-index rebuild; null otherwise. */
  historySearchRebuildProgress: {
    processedRuns: number;
    totalRuns: number;
  } | null;
  historySearchFilters: HistorySearchFilterState;
  pendingHistorySearchNavigation: PendingHistorySearchNavigation | null;

  // Run history display state
  isViewingHistory: boolean; // true when showing a historical run (not live)
  /** The displayed lineage's runs, newest first. Stable identities only — run
   * navigation addresses runs by `runRef`, never by position in this array. */
  runSummaries: RunSummary[];
  /** The child run a run-mode inline frame shows, as the host summarized it; null otherwise. */
  shownRunSummary: RunSummary | null;
  /**
   * Child attempt rows of the run on screen, as the host summarized them. Replaced by
   * every `RUN_VIEW_LOADED` (so a switch clears them) and refreshed by
   * `CHILD_RUN_ROWS_UPDATED` while that same run stays shown.
   */
  childRunRows: ChildRunRowData[];
  /** Warnings the run on screen finished with; replaced by every `RUN_VIEW_LOADED`. */
  runWarnings: RunWarning[];
  resolvedWorkflowSources: NonNullable<
    RunViewLoadedMessage["resolvedWorkflowSources"]
  >;
  /** The run-mode frame's child run is the live instance this client is bound to (its snapshot carried live state). */
  shownRunBoundLive: boolean;
  /**
   * Mirrors `WorkflowLineageDescriptor.isSystemGenerated` for the lineage
   * currently displayed (e.g. commit message generation) — set on every
   * `RUN_VIEW_LOADED` snapshot, so it always reflects the lineage that
   * snapshot actually applied. Drives read-only lockdown of workflow-mutating
   * controls: every property that matters for such a lineage is overridden
   * by its owning feature on the next run anyway (see `CommitSection.tsx`),
   * so editing it in the dashboard has no durable effect.
   */
  viewedLineageIsSystemGenerated: boolean;
  displayedViewAddress: WorkflowViewAddress | null;
  /** Directory containing the definition and timeline for displayedViewAddress. */
  displayedRunDirectory: string | null;
  /**
   * The address whose *content* is actually loaded into `workflowStore` right
   * now — set only when a RUN_VIEW_LOADED snapshot is applied, never by an
   * optimistic navigation or an identity-only publish (WORKFLOW_VIEW_IDENTITY).
   * `displayedViewAddress` is the navigation target and can outrun this by one
   * in-flight request; RUN_VIEW_LOADED's stale-snapshot guard must compare
   * against this field, not `displayedViewAddress`, or a snapshot for a target
   * that was announced but never actually applied gets rejected as regressive
   * against the *previous* workflow's still-resident content. Not persisted —
   * a fresh reload has applied nothing yet regardless of what address was last
   * displayed.
   */
  appliedViewAddress: WorkflowViewAddress | null;
  /**
   * The definition revision of the content `appliedViewAddress` names, moved
   * only by messages that actually replace that content (a RUN_VIEW_LOADED
   * snapshot, a STEPS_EXTENDED queue push).
   *
   * Deliberately separate from `displayedDefinitionRevision`, which is the
   * optimistic-concurrency token the client echoes on its next mutation or run
   * action and therefore has to advance the moment a write lands — including
   * from a bare WORKFLOW_VIEW_IDENTITY published ahead of the snapshot that
   * write triggered. RUN_VIEW_LOADED's stale/replay comparisons are about
   * content and must use this field: judging an incoming snapshot against a
   * revision the client only holds as a promise would drop the very snapshot
   * that fulfils it. Not persisted, for the same reason as
   * `appliedViewAddress`.
   */
  appliedDefinitionRevision: number | null;
  /** Latest client-initiated run-view request; not persisted across reloads. */
  pendingRunViewRequestId: string | null;
  /** Last request retired by the watchdog, eligible for one late snapshot. */
  retiredRunViewRequestId: string | null;
  /**
   * The address `pendingRunViewRequestId` asked for. Recorded for *every*
   * pending request, unlike `pendingRunViewSwitch` (cross-lineage only), so the
   * run-view watchdog can reissue a lost request in either case. Not read as a
   * navigation target — that is `displayedViewAddress`, which other messages
   * may legitimately move while this request is still outstanding.
   */
  pendingRunViewAddress: WorkflowViewAddress | null;
  /**
   * Set while the latest run-view request crosses lineages — i.e. a workflow
   * switch whose snapshot has not arrived yet. Drives the instant header
   * rename and the panel loading overlay. Cleared with the request.
   */
  pendingRunViewSwitch: {
    requestId: string;
    workflowName: string | null;
    address: WorkflowViewAddress;
  } | null;
  /**
   * True once the run-view watchdog has had to reissue the pending request, so
   * the switch overlay can say so rather than looking indistinguishable from a
   * first attempt. Cleared with the request.
   */
  runViewLoadRetrying: boolean;
  /**
   * Everything `requestRunViewLoad` overwrote optimistically, captured so a
   * request that is never answered can be undone instead of abandoned.
   *
   * Abandoning it leaves the client *addressed* to the workflow it failed to
   * load while `workflowStore` still holds the previous one — the header names
   * one workflow and the panels show another, and every addressed control
   * (Run/Resume/Stop, the run selector) targets a lineage whose content was
   * never applied. A failed navigation must land back on a coherent view, not
   * on a half-applied one, so the give-up path restores this verbatim.
   */
  runViewLoadRollback: RunViewLoadRollback | null;
  executionRunRef: string | null;
  /** Optimistic revisions paired with the current addressed definition snapshot. */
  displayedDefinitionRevision: number | null;
  displayedDescriptorRevision: number | null;
  /** Durable rewind marker from the addressed run snapshot. */
  pendingRewind: {
    fromStepIndex: number;
    baseDefinitionRevision: number;
  } | null;
  /**
   * The last run view whose definition was changed outside ctrlyoke, with
   * what changed. Keyed by address so a switch that skips `RUN_VIEW_LOADED`
   * can never show the banner on another workflow. Not persisted.
   */
  definitionChangedOutside: {
    address: WorkflowViewAddress;
    changes: RunDefinitionChange[];
    unrecorded?: boolean;
  } | null;
  /**
   * This client's inline-projection stack exactly as the host last published
   * it (`INLINE_PROJECTION_VIEW`), outermost first; empty outside a
   * projection. The webview never derives a frame's address: an uncommitted
   * frame keeps `address: null` and `pending: true` until
   * `INLINE_PROJECTION_FRAMES_COMMITTED` names it. Not persisted: an
   * uncommitted chain cannot survive a reload.
   */
  inlineFrames: InlineProjectionViewFrame[];
  /**
   * Child attempts' redacted histories, loaded for their "View N changes"
   * dialog and keyed by `childRunChangesKey`. Not persisted; the newest few
   * are kept (`CHILD_CHANGE_HISTORY_LIMIT`).
   */
  childChangeHistories: Record<string, WorkflowOutputHistory>;
  /** The child attempt whose changes dialog is open or loading; null when none. */
  childChangesDialog: {
    run: ChildRunAddress;
    requestId: string;
    /** The attempt's workflow name, for the dialog subtitle. */
    name: string;
  } | null;
  /**
   * The open "Runs of this step" menu's list: the request it waits on and,
   * once the host answered, its entries. One menu is open at a time. Not
   * persisted; cleared when the menu closes.
   */
  stepChildRuns: {
    requestId: string;
    entries: StepChildRunEntry[] | null;
  } | null;
  /** The draft or run the stack hangs from; null under an unaddressed new workflow. */
  inlineProjectionBase: WorkflowLineageViewAddress | null;
  /** The breadcrumb's root crumb text, as the host built it; null while it sent none. */
  inlineBaseLabel: string | null;
  /** Why the innermost frame cannot be edited, while its level-1 step has started. */
  inlineProjectionReadOnly: InlineProjectionReadOnlyState | null;
  /** Why the host last closed frames on its own (re-resolution), until the next view. */
  inlineProjectionNotice: string | null;
  /**
   * The last projection edit the parent refused, until a later commit lands.
   * The banner and the rejected input it keeps visible are rendered from this.
   * A refusal is followed by the host re-projecting the frame from the parent;
   * `reloadedAtRevision` records that reload's base revision (null until it
   * arrives), and only a view past it — a commit made after the reload —
   * clears the failure.
   */
  inlineCommitFailure:
    | (Pick<
        InlineProjectionCommitFailedMessage,
        "reason" | "error" | "address"
      > & { reloadedAtRevision: number | null })
    | null;
  /**
   * Identity of the frame whose snapshot `workflowStore` holds (its
   * {@link inlineFrameEpochKey}), so a re-publish of the same frame keeps the
   * undo history and a different frame starts a new epoch. Not persisted.
   */
  inlineEpochKey: string | null;
  /**
   * Set when the lineage currently displayed is deleted (from history) while
   * being viewed in this session — the backing files are gone, but the cached
   * view stays on screen until the user navigates away. Not persisted: a
   * reload has no in-memory view to protect. Whether the banner/lockdown is
   * *currently* active is derived by comparing this against
   * `displayedViewAddress` (see `useIsViewingDeletedWorkflow`), not read
   * directly, so navigating away — by any means, not just the banner's Close
   * action — silently retires it.
   */
  viewingDeletedWorkflow: {
    workflowKey: WorkflowKey;
    workflowName: string;
  } | null;

  // Save workflow dialog state
  saveWorkflowDialogOpen: boolean;
  saveWorkflowDialogData: SaveWorkflowDialogData | null;
  savePathCheck: SavePathCheck | null;
  runExportDialogData: RunExportDialogData | null;
  runImportDialogData: RunImportDialogData | null;

  // Duplicate workflow dialog state
  duplicateWorkflowDialogOpen: boolean;
  duplicateWorkflowDialogData: DuplicateWorkflowDialogData | null;
  duplicateWorkflowRequest: DuplicateWorkflowRequest | null;
  duplicateWorkflowError: string | null;

  // Web-native file/directory picker modal (standalone/hosted mode only) —
  // one canonical transient request shared by every caller, plus its persisted
  // last successful directory.
  fileBrowserState: FileBrowserRequest | null;
  /** Last successfully selected directory in the web-native file browser. */
  fileBrowserLastDirectory: string | null;
  /** Shared persisted sort preference for hosted workspace entry listings. */
  workspaceEntrySort: WorkspaceEntrySort;
  /** Last folder selected via the native OS picker for Save As location; cleared after SaveWorkflowDialog consumes it */
  saveLocationSelection: { path: string } | null;

  // New workflow modal state
  newWorkflowModalOpen: boolean;
  createWorkflowPending: boolean;
  openCreateTemplateForm: boolean;
  templates: TemplateInfo[];
  templateCatalog: TemplateInfo[];
  currentTemplate: TemplateInfo | null;
  defaultTemplateId: string;
  defaultTemplateConfirmedId: string | null;
  defaultTemplateSource: TemplateVariableDefaultSource;
  /** Scope used by the last successful template-default save. */
  lastSavedTemplateScope: SettingWriteScope;
  templateVariableDefaultsSaved: {
    templateId: string;
    variableNames: string[];
    scope: SettingWriteScope;
  } | null;
  /** Last file selected via OS file picker for a template variable; cleared after TemplateModal consumes it */
  templateFileSelection: { variable: string; path: string } | null;
  /** Result of the last CREATE_CUSTOM_TEMPLATE request; cleared after TemplateModal consumes it */
  customTemplateCreated: {
    templates: TemplateInfo[];
    templateId?: string;
    error?: string;
  } | null;

  // Recent workflows dropdown
  recentWorkflows: RecentWorkflow[];
  /**
   * False until the host has answered GET_RECENT_WORKFLOWS once, so the
   * dropdown can tell "still loading" apart from "no history". Building the
   * list scans every lineage, which takes seconds on a large history.
   */
  recentWorkflowsLoaded: boolean;
  /** `seq` of the last full list applied; older lists and rows are dropped. */
  recentWorkflowsListSeq: number;
  /**
   * The host's IANA time zone, from `RECENT_WORKFLOWS`. Schedule times are
   * the host's wall clock; undefined until the first list arrives.
   */
  hostTimeZone: string | undefined;
  /**
   * `seq` of each row pushed since that list, by workflow key. A full list
   * that began scanning before a row was pushed must not overwrite that row.
   */
  recentWorkflowRowSeqs: Record<string, number>;
  recentWorkflowsDropdownOpen: boolean;

  // Multi-workflow support
  loadedWorkflows: WorkflowSummary[];
  /**
   * Instance ids observed RUNNING/PAUSING during this dashboard session — the
   * admission ledger for the workflow dropdown's pinned "Running" region.
   *
   * The region can't be a pure function of execution state. `loadedWorkflows`
   * mirrors the orchestrator's instance registry, which holds *every* loaded
   * instance — so merely opening a lineage whose latest run was left paused on
   * disk would otherwise pin it as if it were executing here. Membership is
   * therefore earned by running: a workflow enters on RUNNING/PAUSING and is
   * retained across the subsequent PAUSED (the run is still the one you
   * started, and its Resume/Stop still have exactly one referent), until it
   * reaches a terminal state or the instance goes away.
   *
   * Deliberately not persisted: a stale ledger restored after a window reload
   * would re-pin paused runs this session never executed. Reloading the webview
   * mid-pause therefore demotes the row to an ordinary lineage row, still
   * badged PAUSED — the safe direction to fail.
   */
  observedRunningWorkflowIds: Set<string>;
  activeWorkflowId: string | null;
  activeWorkflowWorkingFilePath: string | null;
  workspaceWorktreeOwnership: WorkspaceWorktreeOwnership | null;

  // Loading states
  isLoading: boolean;
  loadingMessage: string | null;

  // Whether the output pane's run summary banner (run id, date, status,
  // token/cost totals) stays fixed at the top while scrolling, or scrolls
  // away as the first row of content. Persisted so it survives reloads.
  runBannerPinned: boolean;
  // Whether the header of the step being read sticks below the run banner
  // while scrolling through that step's output. Global and persisted, like
  // runBannerPinned; the header rows carry the toggle.
  stepHeaderPinned: boolean;
  /**
   * `getTargetKey` of every step with output rows inside the output pane's
   * viewport, so the steps panel can mark what is on screen. Transient: only
   * written while the output tab is visible, and cleared when it is not.
   */
  outputInViewTargetKeys: readonly string[];
  /**
   * The topmost of `outputInViewTargetKeys`: the step being read, which the
   * steps panel keeps in view. Written and cleared with them.
   */
  outputReadingTargetKey: string | null;

  // Terminal tab state (per workflow, defaults to 'output')
  activeOutputTabs: Record<string, OutputTab>;
  /** Lineages whose output tab should be selected as soon as their instance loads. */
  pendingOutputTabs: { workflowKey: WorkflowKey; tab: OutputTab }[];
  // Workflows with at least one running terminal session
  terminalActiveWorkflows: Set<string>;

  // Terminal session rail layout — persisted
  terminalRailCollapsed: boolean;
  terminalRailSizePx: number;

  // Notification toast queue (transient, not persisted)
  toastQueue: ToastItem[];
  // Result for the component-local harness detection retry control.
  harnessDetectionRetryResult: HarnessDetectionRetryResult | null;

  // Content preview modal (git diff / prior-context XML / mcp config JSON) — transient, not persisted
  contentPreviewModal: {
    title: string;
    content: string;
    language: "diff" | "xml" | "json";
    ref: string;
  } | null;

  /**
   * Discard-continuation/start-new-run-instead hit unsaved edits to the
   * rewound suffix and needs the user to confirm losing them. Rendered as an
   * in-app modal — never a native OS dialog — so hosted browser clients see
   * it too. Transient, not persisted.
   */
  suffixEditConfirmation: {
    action: "discardContinuation" | "startNewRunInstead";
    address: Extract<WorkflowViewAddress, { kind: "run" }>;
    expectedDefinitionRevision: number;
    expectedDescriptorRevision: number;
  } | null;

  // Footer quick picker state (transient, not persisted)
  footerOpenPicker: FooterPicker | null;

  // Mobile drawer/overlay state — persisted so user preference survives restarts
  mobileStepsOpen: boolean;
  mobileStepsMode: "sidebar" | "fullwidth";
  mobileWorkflowPropsOpen: boolean;

  // Transient, not persisted: consumed by WorkflowPropertiesPanel.
  workflowVariableRevealRequest: WorkflowVariableRevealRequest | null;
  conditionPresetRevealRequest: { name?: string; nonce: number } | null;
  worktreePresetRevealRequest: { name?: string; nonce: number } | null;

  // Transient, not persisted: claimed by the targeted picker.
  pickerShortcutRequest: PickerShortcutRequest | null;

  // Global settings drawer state
  globalSettingsOpen: boolean;
  globalSettingsActiveTab: string;
  // Transient, not persisted: consumed by GlobalSettingsDrawer, which opens
  // `page` and scrolls the element with `data-settings-search-id={id}` into
  // view.
  globalSettingsRevealRequest: GlobalSettingsRevealRequest | null;

  // Startup overlay — true once STARTUP_COMPLETE is received (or StartupOverlay's
  // safety timeout fires). WORKFLOW_LOADED deliberately does not set this.
  // NOT persisted: every panel open should show the overlay until startup settles.
  startupReady: boolean;
  devRestarting: boolean;
  /** True when the host window has no folder open; the overlay offers to open one and startup never completes. */
  workspaceFolderRequired: boolean;
  /** True when ctrlyoke has not yet been initialized in this workspace and the user must approve before startup proceeds. */
  workspaceInitRequired: boolean;
  /** True after workspace init when the user should choose a panel layout preference (first install only). */
  showLayoutPreference: boolean;

  // This client's identity assigned by the extension host on connect.
  // Used to derive isController for terminal sessions.
  myClientId: string;

  // Dev-only "UX Snapshot" capture button visibility. Local UI preference,
  // persisted alongside the other panel/layout prefs (not a synced workflow
  // setting). Only takes effect in dev builds (see DeveloperSection).
  uxSnapshotButtonVisible: boolean;
  // Transient capture progress for the UX snapshot button's icon feedback:
  // idle → capturing (spinner) → saved (green check) / error, then back to idle.
  uxSnapshotStatus: "idle" | "capturing" | "saved" | "error";
}

/**
 * UI actions
 */
interface UiActions {
  setHostCapabilities: (capabilities: DashboardHostCapability[]) => void;
  // Section toggles
  togglePromptsCollapse: () => void;
  toggleWorkflowListSectionCollapsed: (section: WorkflowListSection) => void;
  toggleFinalStepFooterExpanded: () => void;
  toggleAttemptList: (listKey: string) => void;
  setFinalStepFooterExpanded: (expanded: boolean) => void;
  toggleOutputCollapse: () => void;
  toggleEditorCollapse: () => void;
  setPromptsCollapsed: (collapsed: boolean) => void;
  setOutputCollapsed: (collapsed: boolean) => void;
  setEditorCollapsed: (collapsed: boolean) => void;
  toggleDiffsCollapsed: () => void;
  setDiffsCollapsed: (collapsed: boolean) => void;
  expandAllDiffs: () => void;
  collapseAllDiffs: () => void;
  setUndoDialogDiffsCollapsed: (collapsed: boolean) => void;

  // Panel sizes (persisted, written from App.tsx resize handlers)
  setLastDesktopSizes: (sizes: Partial<DesktopPanelSizes>) => void;
  setLastMobileSizes: (sizes: Partial<MobilePanelSizes>) => void;

  // Drawer toggles
  togglePromptPropertiesDrawer: () => void;
  openPromptPropertiesDrawer: () => void;
  closePromptPropertiesDrawer: () => void;
  setPromptPropertiesActivePage: (page: DrawerPage) => void;
  setWorkflowPropertiesActivePage: (page: DrawerPage) => void;

  // Settings panel
  toggleSettingsCollapse: () => void;
  setSettingsCollapsed: (collapsed: boolean) => void;

  // Output panel
  setOutputScrollTarget: (
    workflowId: string,
    target: OutputScrollTarget
  ) => void;
  toggleHiddenOutputTarget: (workflowKey: string, targetKey: string) => void;
  /** Hide or show every key in `targetKeys` together (e.g. all final-step passes). */
  setOutputTargetsHidden: (
    workflowKey: string,
    targetKeys: readonly string[],
    hidden: boolean
  ) => void;
  /**
   * Hide every present target except `soloTargetKeys`; soloing the same set
   * again clears the filter.
   */
  soloOutputTargets: (
    workflowKey: string,
    soloTargetKeys: readonly string[],
    allPresentTargetKeys: readonly string[]
  ) => void;
  /**
   * Hide or show one attempt of a step. `presentAttemptKeys` are all of the
   * step's attempts in the output: hiding the last visible one hides the step,
   * and showing one attempt of a hidden step leaves the others hidden.
   */
  setOutputAttemptHidden: (
    address: string,
    targetKey: string,
    attemptKey: string,
    presentAttemptKeys: readonly string[],
    hidden: boolean
  ) => void;
  clearHiddenOutputTargets: (workflowKey: string) => void;
  pruneHiddenOutputTargets: (
    workflowKey: string,
    presentTargetKeys: ReadonlySet<string>,
    presentSubagentKeys?: ReadonlySet<string>,
    presentChildOutputKeys?: ReadonlySet<string>,
    presentAttemptKeys?: ReadonlySet<string>
  ) => void;
  setSubagentScope: (address: string, scope: OutputSubagentScope) => void;
  toggleHiddenSubagent: (address: string, key: string) => void;
  setHiddenSubagents: (
    address: string,
    keys: readonly string[],
    hidden: boolean
  ) => void;
  soloSubagent: (
    address: string,
    key: string,
    allKeys: readonly string[]
  ) => void;
  toggleHiddenChildOutput: (address: string, key: string) => void;
  setHiddenChildOutputs: (
    address: string,
    keys: readonly string[],
    hidden: boolean
  ) => void;
  /** Hide one event, by its `outputEventKey`. */
  hideOutputEvent: (address: string, eventKey: string) => void;
  /**
   * Show what a stub row stands for, or fold it away again. The stub of a
   * single hidden event un-hides that event instead of expanding.
   */
  toggleExpandedHiddenRun: (address: string, key: string) => void;
  clearOutputFilters: (address: string) => void;
  setOutputHiddenKindsDraft: (kinds: HistoryEventKind[] | null) => void;
  /**
   * Record the kind filter now in effect. A change bumps `outputFilterVersion`
   * so the output pane remeasures, whichever surface made the change. Safe to
   * call from several mounted hooks: only the first sees the change.
   */
  syncOutputEventKindsKey: (key: string) => void;
  setPendingFindRequest: (request: PendingOutputFindRequest | null) => void;
  requestNewWorkflowNaming: () => void;
  setFocusModeOpen: (open: boolean) => void;
  toggleFocusMode: () => void;
  openHistorySearch: () => void;
  closeHistorySearch: () => void;
  toggleHistorySearch: () => void;
  setHistorySearchQuery: (query: string) => void;
  setHistorySearchListingId: (listingId: string | null) => void;
  setHistorySearchDeep: (deep: boolean) => void;
  setHistorySearchRegex: (regex: boolean) => void;
  setHistorySearchError: (error: string | null) => void;
  setHistorySearchFilters: (filters: HistorySearchFilterState) => void;
  resetHistorySearchFilters: () => void;
  /**
   * Replaces the listing when `options.offset` is absent, or merges one page
   * into it at that absolute offset when present.
   */
  setHistorySearchResults: (
    results: HistorySearchResult[],
    loading: boolean,
    options?: {
      offset?: number;
      totalCount?: number;
      countState?: HistorySearchCountState;
      indexState?: HistorySearchIndexState;
    }
  ) => void;
  setHistorySearchRebuildProgress: (
    progress: { processedRuns: number; totalRuns: number } | null
  ) => void;
  setPendingHistorySearchNavigation: (
    nav: PendingHistorySearchNavigation | null
  ) => void;

  // Save workflow dialog
  openSaveWorkflowDialog: (data: SaveWorkflowDialogData) => void;
  closeSaveWorkflowDialog: () => void;
  beginSavePathCheck: (
    requestId: string,
    path: string,
    address: WorkflowViewAddress
  ) => void;
  resolveSavePathCheck: (result: Omit<SavePathCheck, "checking">) => void;
  clearSavePathCheck: () => void;
  openRunExportDialog: (data: RunExportDialogData) => void;
  updateRunExportDialog: (
    requestId: string,
    update: Partial<RunExportDialogData>
  ) => void;
  closeRunExportDialog: () => void;
  openRunImportDialog: (data: RunImportDialogData) => void;
  updateRunImportDialog: (
    requestId: string,
    update: Partial<RunImportDialogData>
  ) => void;
  closeRunImportDialog: () => void;

  // Duplicate workflow dialog
  openDuplicateWorkflowDialog: (
    data: Omit<DuplicateWorkflowDialogData, "invoker">,
    invoker?: HTMLElement | null
  ) => void;
  closeDuplicateWorkflowDialog: () => void;
  beginDuplicateWorkflowRequest: (request: DuplicateWorkflowRequest) => void;
  retireDuplicateWorkflowRequest: (error: string) => void;
  setDuplicateWorkflowError: (error: string | null) => void;

  // File browser modal (standalone/hosted mode)
  openFileBrowser: (request: FileBrowserRequest) => void;
  closeFileBrowser: () => void;
  setFileBrowserLastDirectory: (path: string) => void;
  setWorkspaceEntrySort: (sort: WorkspaceEntrySort) => void;
  setSaveLocationSelection: (selection: { path: string } | null) => void;

  // New workflow modal
  openNewWorkflowModal: (data: {
    templates: TemplateInfo[];
    defaultTemplateId?: string;
    defaultTemplateSource?: TemplateVariableDefaultSource;
    openCreateTemplateForm?: boolean;
  }) => void;
  closeNewWorkflowModal: () => void;
  setCreateWorkflowPending: (pending: boolean) => void;
  setCurrentTemplate: (template: TemplateInfo | null) => void;
  setDefaultTemplateId: (id: string) => void;
  setDefaultTemplateConfirmedId: (id: string | null) => void;
  setDefaultTemplateSource: (source: TemplateVariableDefaultSource) => void;
  setLastSavedTemplateScope: (scope: SettingWriteScope) => void;
  setTemplateVariableDefaultsSaved: (
    saved: {
      templateId: string;
      variableNames: string[];
      scope: SettingWriteScope;
    } | null
  ) => void;
  setTemplates: (templates: TemplateInfo[]) => void;
  setTemplateCatalog: (templates: TemplateInfo[]) => void;
  setTemplateFileSelection: (
    selection: { variable: string; path: string } | null
  ) => void;
  setCustomTemplateCreated: (
    result: {
      templates: TemplateInfo[];
      templateId?: string;
      error?: string;
    } | null
  ) => void;

  // Recent workflows
  /**
   * Replaces the list. With the host's `seq`, rows pushed after that list
   * began scanning survive it, and a list older than the last one is dropped.
   * Without one (local optimistic edits) it replaces outright.
   */
  setRecentWorkflows: (workflows: RecentWorkflow[], seq?: number) => void;
  /** Applies one pushed row (`RECENT_WORKFLOW_UPDATED`) unless something newer already landed. */
  upsertRecentWorkflow: (workflow: RecentWorkflow, seq: number) => void;
  setHostTimeZone: (timeZone: string | undefined) => void;
  /**
   * Patches the recent-workflow entry sharing this summary's lineage
   * (execution state, step count, token totals, worktree) in place. Recent
   * entries only otherwise refresh via a full `RECENT_WORKFLOWS` re-fetch, so
   * without this a lineage's dropdown row keeps showing whatever state it had
   * when the list was last requested — stale until the dropdown is reopened.
   */
  updateRecentWorkflowFromSummary: (summary: WorkflowSummary) => void;
  setRecentWorkflowSchedule: (
    workflowKey: WorkflowKey,
    schedule: WorkflowSchedule
  ) => void;
  clearRecentWorkflowSchedule: (workflowKey: WorkflowKey) => void;
  toggleRecentWorkflowsDropdown: () => void;
  closeRecentWorkflowsDropdown: () => void;

  // Multi-workflow support
  setLoadedWorkflows: (workflows: WorkflowSummary[]) => void;
  addLoadedWorkflow: (workflow: WorkflowSummary) => void;
  removeLoadedWorkflow: (workflowId: string) => void;
  updateLoadedWorkflow: (workflow: WorkflowSummary) => void;
  setActiveWorkflowId: (id: string | null) => void;
  setActiveWorkflowWorkingFilePath: (path: string | null) => void;
  setWorkspaceWorktreeOwnership: (
    ownership: WorkspaceWorktreeOwnership | null
  ) => void;
  setViewingDeletedWorkflow: (
    value: { workflowKey: WorkflowKey; workflowName: string } | null
  ) => void;

  // Run summary banner pin state
  toggleRunBannerPinned: () => void;
  toggleStepHeaderPinned: () => void;
  setOutputInViewTargetKeys: (
    keys: readonly string[],
    readingTargetKey?: string | null
  ) => void;

  // Loading state
  setLoading: (loading: boolean, message?: string) => void;

  // Toast notifications
  enqueueToast: (toast: ToastInput) => void;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  showToast: (
    message: string,
    severity?: UserFeedbackSeverity,
    options?: ToastOptions
  ) => void;
  hideToast: () => void;
  setHarnessDetectionRetryResult: (
    result: HarnessDetectionRetryResult | null
  ) => void;

  // Content preview modal
  setContentPreviewModal: (
    modal: {
      title: string;
      content: string;
      language: "diff" | "xml" | "json";
      ref: string;
    } | null
  ) => void;

  // Suffix-edit discard confirmation modal
  setSuffixEditConfirmation: (
    confirmation: {
      action: "discardContinuation" | "startNewRunInstead";
      address: Extract<WorkflowViewAddress, { kind: "run" }>;
      expectedDefinitionRevision: number;
      expectedDescriptorRevision: number;
    } | null
  ) => void;

  // Terminal tab switching
  setActiveOutputTab: (workflowId: string, tab: OutputTab) => void;
  forceOutputTabForWorkflow: (workflowKey: WorkflowKey, tab: OutputTab) => void;
  setTerminalSessionActive: (workflowId: string, active: boolean) => void;

  // Terminal session rail layout
  setTerminalRailCollapsed: (collapsed: boolean) => void;
  setTerminalRailSizePx: (px: number) => void;

  // Run history view
  setHistoryView: () => void;
  clearHistoryView: () => void;
  setDisplayedRunView: (
    address: WorkflowViewAddress,
    summaries: RunSummary[],
    executionRunRef?: string,
    revisions?: { definitionRevision: number; descriptorRevision: number },
    pendingRewind?: { fromStepIndex: number; baseDefinitionRevision: number },
    runDirectory?: string,
    isSystemGenerated?: boolean
  ) => void;
  setDisplayedViewIdentity: (
    address: WorkflowViewAddress,
    definitionRevision: number,
    descriptorRevision: number,
    runDirectory?: string,
    isSystemGenerated?: boolean
  ) => void;
  adoptDescriptorRevision: (
    address: WorkflowViewAddress,
    descriptorRevision: number
  ) => void;
  markExecutionRunFinished: (executionState: ExecutionState) => void;
  markExecutionRunStarted: () => void;
  updateRunSummaryWorktree: (
    runRef: WorkflowRunAddress["runRef"],
    worktree: WorktreeRunProjection
  ) => void;
  applyShownRunSummaryUpdate: (update: {
    run?: RunAddress;
    isChildRun: boolean;
    summary?: RunSummary;
    runWarnings?: RunWarning[];
  }) => void;
  /** Marks `address` and its revision as the content applied to `workflowStore`. */
  markViewAddressApplied: (
    address: WorkflowViewAddress,
    definitionRevision: number
  ) => void;
  /** Advances the applied revision for content pushed without a full snapshot. */
  markAppliedDefinitionRevision: (definitionRevision: number) => void;
  setDefinitionChangedOutside: (
    value: UiState["definitionChangedOutside"]
  ) => void;
  setChildChangeHistory: (key: string, history: WorkflowOutputHistory) => void;
  openChildChangesDialog: (
    run: ChildRunAddress,
    requestId: string,
    name: string
  ) => void;
  closeChildChangesDialog: () => void;
  /** Start waiting for a step's child-run list (replaces any earlier one). */
  beginStepChildRuns: (requestId: string) => void;
  /** Apply the host's list when it answers the request still being waited on. */
  setStepChildRuns: (requestId: string, entries: StepChildRunEntry[]) => void;
  /** Drop a deleted attempt from the open list. */
  removeStepChildRun: (run: ChildRunAddress) => void;
  clearStepChildRuns: () => void;
  /** Adopt a published inline-projection stack with at least one frame. */
  setInlineProjectionView: (view: {
    frames: InlineProjectionViewFrame[];
    base: WorkflowLineageViewAddress | null;
    baseLabel?: string | null;
    readOnly: InlineProjectionReadOnlyState | null;
    notice: string | null;
    epochKey: string;
  }) => void;
  /**
   * A lazy first write gave uncommitted frames their real addresses: swap
   * each one's pending marker for it, without reloading anything.
   */
  markInlineFramesCommitted: (
    frames: Array<{
      depth: number;
      address: Extract<WorkflowViewAddress, { kind: "inline" }>;
    }>
  ) => void;
  setInlineCommitFailure: (failure: UiState["inlineCommitFailure"]) => void;
  /** The client left its projection: drop every frame and its state. */
  clearInlineProjection: (notice?: string | null) => void;
  requestRunViewLoad: (
    address: WorkflowViewAddress,
    summaries: RunSummary[],
    executionRunRef?: string,
    /** Display name for the switch overlay when the caller knows it. */
    targetWorkflowName?: string
  ) => string;
  clearPendingRunViewLoad: () => void;
  /** Records that the watchdog has reissued the outstanding run-view request. */
  markRunViewLoadRetrying: () => void;
  /**
   * Retires the pending request *and* undoes its optimistic view move, so a
   * navigation that could not be completed ends on the workflow the client is
   * actually showing rather than on a header/content mismatch.
   */
  rollbackRunViewLoad: () => void;

  // Dropdown hide feature
  hideDropdownOption: (namespace: string, value: string) => void;
  unhideDropdownOption: (namespace: string, value: string) => void;
  clearHiddenDropdownOptions: (namespace: string) => void;

  // Footer quick picker
  setFooterOpenPicker: (picker: FooterPicker | null) => void;

  // Mobile drawer actions
  toggleMobileSteps: () => void;
  setMobileStepsMode: (mode: "sidebar" | "fullwidth") => void;
  toggleMobileWorkflowProps: () => void;
  closeMobileSteps: () => void;
  closeMobileWorkflowProps: () => void;
  /**
   * Open the workflow properties panel (the mobile overlay when `mobile`,
   * otherwise the desktop sidebar) and focus `name`'s Variables row.
   */
  revealWorkflowVariable: (name: string, options: { mobile: boolean }) => void;
  clearWorkflowVariableRevealRequest: () => void;
  revealConditionPresets: (
    name: string | undefined,
    options: { mobile: boolean }
  ) => void;
  clearConditionPresetRevealRequest: () => void;
  /**
   * Open the workflow properties panel and reveal the Worktree presets
   * section, expanding and focusing `name`'s row when given.
   */
  revealWorktreePresets: (
    name: string | undefined,
    options: { mobile: boolean }
  ) => void;
  clearWorktreePresetRevealRequest: () => void;
  /**
   * Open the workflow properties panel (the mobile overlay when `mobile`) on
   * `page`. The step drawer's Definitions link and the Inherit row's "Edit
   * workflow value" pencil both point here.
   */
  openWorkflowPropertiesPage: (
    page: DrawerPage,
    options: { mobile: boolean }
  ) => void;
  /**
   * Record a picker shortcut press. A workflow-level target also opens the
   * workflow properties panel (the mobile overlay when `mobile`), so its
   * picker can mount and claim the request.
   */
  requestPickerShortcut: (
    target: PickerShortcutTarget,
    options: { mobile: boolean }
  ) => void;
  /** Drop the request, but only if it is still the one with `nonce`. */
  clearPickerShortcutRequest: (nonce: number) => void;

  // Global settings drawer actions
  toggleGlobalSettings: () => void;
  closeGlobalSettings: () => void;
  setGlobalSettingsTab: (tab: string) => void;
  /**
   * Open the settings drawer at a settings catalog entry: its tab, its
   * sub-page, scrolled to it. Pass the entry from `SETTINGS_CATALOG`.
   */
  revealGlobalSetting: (target: {
    id: string;
    tab: string;
    page?: DrawerPage;
  }) => void;
  clearGlobalSettingsRevealRequest: () => void;

  /**
   * Closes the Global Settings and History Search drawers together —
   * switching workflows is treated as a "click outside" for both fullscreen-ish
   * drawers, which otherwise stay open across an unrelated lineage switch.
   */
  closeFullscreenDrawers: () => void;

  // Startup overlay
  setStartupReady: (ready: boolean) => void;
  setDevRestarting: (restarting: boolean) => void;
  setWorkspaceFolderRequired: (required: boolean) => void;
  setWorkspaceInitRequired: (required: boolean) => void;
  setShowLayoutPreference: (show: boolean) => void;

  // Client identity
  setMyClientId: (clientId: string) => void;

  // Dev-only UX snapshot button
  setUxSnapshotButtonVisible: (visible: boolean) => void;
  setUxSnapshotStatus: (
    status: "idle" | "capturing" | "saved" | "error"
  ) => void;

  // Reset UI to defaults
  resetUi: () => void;
  // Reset persisted layout state to initial defaults (for dev testing)
  resetLayoutState: () => void;
}

const initialState: UiState = {
  hostCapabilities: [],
  hiddenDropdownOptions: {},
  shownDropdownOptions: {},
  saveWorkflowDialogOpen: false,
  saveWorkflowDialogData: null,
  savePathCheck: null,
  runExportDialogData: null,
  runImportDialogData: null,
  duplicateWorkflowDialogOpen: false,
  duplicateWorkflowDialogData: null,
  duplicateWorkflowRequest: null,
  duplicateWorkflowError: null,
  fileBrowserState: null,
  fileBrowserLastDirectory: null,
  workspaceEntrySort: DEFAULT_WORKSPACE_ENTRY_SORT,
  saveLocationSelection: null,
  stepsCollapsed: false,
  collapsedWorkflowListSections: [],
  finalStepFooterExpanded: false,
  expandedAttemptListKeys: new Set<string>(),
  outputCollapsed: false,
  editorCollapsed: false,
  diffsCollapsed: true, // collapsed by default to keep the DOM lean
  diffResetVersion: 0,
  undoDialogDiffsCollapsed: true, // dialog defaults collapsed independently
  lastDesktopSizes: { ...DEFAULT_DESKTOP_SIZES },
  lastMobileSizes: { ...DEFAULT_MOBILE_SIZES },
  promptPropertiesDrawerOpen: false,
  promptPropertiesActivePage: DRAWER_PAGES.HARNESS,
  workflowPropertiesActivePage: DRAWER_PAGES.HARNESS,
  settingsCollapsed: false,
  outputScrollTargets: {},
  outputFilters: {},
  outputFilterVersion: 0,
  outputHiddenKindsDraft: null,
  outputEventKindsKey: null,
  pendingFindRequest: null,
  newWorkflowNamingRequest: 0,
  focusModeOpen: false,
  isHistorySearchOpen: false,
  historySearchResults: [],
  historySearchQuery: "",
  historySearchListingId: null,
  historySearchDeep: false,
  historySearchRegex: false,
  historySearchError: null,
  historySearchLoading: false,
  historySearchTotalCount: 0,
  historySearchCountState: HISTORY_SEARCH_COUNT_STATES.EXACT,
  historySearchIndexState: "ready",
  historySearchRebuildProgress: null,
  historySearchFilters: createDefaultHistorySearchFilters(),
  pendingHistorySearchNavigation: null,
  newWorkflowModalOpen: false,
  createWorkflowPending: false,
  openCreateTemplateForm: false,
  templates: [],
  templateCatalog: [],
  currentTemplate: null,
  defaultTemplateId: "blank",
  defaultTemplateConfirmedId: null,
  defaultTemplateSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.TEMPLATE,
  lastSavedTemplateScope: SETTING_SCOPES.WORKSPACE,
  templateVariableDefaultsSaved: null,
  templateFileSelection: null,
  customTemplateCreated: null,
  recentWorkflows: [],
  recentWorkflowsLoaded: false,
  recentWorkflowsListSeq: 0,
  hostTimeZone: undefined,
  recentWorkflowRowSeqs: {},
  recentWorkflowsDropdownOpen: false,
  loadedWorkflows: [],
  observedRunningWorkflowIds: new Set<string>(),
  activeWorkflowId: null,
  activeWorkflowWorkingFilePath: null,
  workspaceWorktreeOwnership: null,
  isLoading: false,
  loadingMessage: null,
  // Off by default: with the step header also pinned, the two together can
  // fill most of a phone-sized output pane. Users who pinned it keep it.
  runBannerPinned: false,
  stepHeaderPinned: true,
  outputInViewTargetKeys: [],
  outputReadingTargetKey: null,
  toastQueue: [],
  harnessDetectionRetryResult: null,
  contentPreviewModal: null,
  suffixEditConfirmation: null,
  activeOutputTabs: {},
  pendingOutputTabs: [],
  terminalActiveWorkflows: new Set<string>(),
  terminalRailCollapsed: true,
  terminalRailSizePx: 140,
  isViewingHistory: false,
  runSummaries: [],
  shownRunSummary: null,
  childRunRows: [],
  runWarnings: [],
  resolvedWorkflowSources: {},
  shownRunBoundLive: false,
  viewedLineageIsSystemGenerated: false,
  displayedViewAddress: null,
  displayedRunDirectory: null,
  appliedViewAddress: null,
  appliedDefinitionRevision: null,
  pendingRunViewRequestId: null,
  retiredRunViewRequestId: null,
  pendingRunViewAddress: null,
  pendingRunViewSwitch: null,
  runViewLoadRetrying: false,
  runViewLoadRollback: null,
  executionRunRef: null,
  displayedDefinitionRevision: null,
  displayedDescriptorRevision: null,
  pendingRewind: null,
  definitionChangedOutside: null,
  inlineFrames: [],
  childChangeHistories: {},
  childChangesDialog: null,
  stepChildRuns: null,
  inlineProjectionBase: null,
  inlineBaseLabel: null,
  inlineProjectionReadOnly: null,
  inlineProjectionNotice: null,
  inlineCommitFailure: null,
  inlineEpochKey: null,
  viewingDeletedWorkflow: null,
  footerOpenPicker: null,
  mobileStepsOpen: false,
  mobileStepsMode: "fullwidth",
  mobileWorkflowPropsOpen: false,
  workflowVariableRevealRequest: null,
  conditionPresetRevealRequest: null,
  worktreePresetRevealRequest: null,
  pickerShortcutRequest: null,
  globalSettingsOpen: false,
  globalSettingsActiveTab: "general",
  globalSettingsRevealRequest: null,
  startupReady: false,
  devRestarting: false,
  workspaceFolderRequired: false,
  workspaceInitRequired: false,
  showLayoutPreference: false,
  myClientId: "",
  uxSnapshotButtonVisible: false,
  uxSnapshotStatus: "idle",
};

/** Append `value` to a namespace's list (moved to the end if already there). */
function addNamespaceValue(
  lists: Record<string, string[]>,
  namespace: string,
  value: string
): Record<string, string[]> {
  return {
    ...lists,
    [namespace]: [
      ...(lists[namespace] ?? []).filter((v) => v !== value),
      value,
    ],
  };
}

/** Drop `value` from a namespace's list. */
function removeNamespaceValue(
  lists: Record<string, string[]>,
  namespace: string,
  value: string
): Record<string, string[]> {
  return {
    ...lists,
    [namespace]: (lists[namespace] ?? []).filter((v) => v !== value),
  };
}

// Fields to persist via vscode.getState()/setState()
const persistedFields = [
  "stepsCollapsed",
  "collapsedWorkflowListSections",
  "outputCollapsed",
  "editorCollapsed",
  "settingsCollapsed",
  "defaultTemplateId",
  "lastSavedTemplateScope",
  "hiddenDropdownOptions",
  "shownDropdownOptions",
  "lastDesktopSizes",
  "lastMobileSizes",
  "diffsCollapsed",
  "undoDialogDiffsCollapsed",
  "runBannerPinned",
  "stepHeaderPinned",
  "terminalRailCollapsed",
  "terminalRailSizePx",
  "globalSettingsActiveTab",
  "promptPropertiesActivePage",
  "workflowPropertiesActivePage",
  "displayedViewAddress",
  "mobileStepsOpen",
  "mobileStepsMode",
  "uxSnapshotButtonVisible",
  "fileBrowserLastDirectory",
  "workspaceEntrySort",
] as const;

/** How many child attempts' histories the store keeps for their changes dialogs. */
const CHILD_CHANGE_HISTORY_LIMIT = 8;

export const useUiStore = create<UiState & UiActions>()(
  persist(
    (set, get) => ({
      ...initialState,

      setHostCapabilities: (hostCapabilities) => set({ hostCapabilities }),

      // ============================================================================
      // SECTION TOGGLES
      // ============================================================================

      togglePromptsCollapse: () =>
        set((state) => ({ stepsCollapsed: !state.stepsCollapsed })),

      toggleWorkflowListSectionCollapsed: (section) =>
        set((state) => ({
          collapsedWorkflowListSections:
            state.collapsedWorkflowListSections.includes(section)
              ? state.collapsedWorkflowListSections.filter((s) => s !== section)
              : [...state.collapsedWorkflowListSections, section],
        })),

      toggleFinalStepFooterExpanded: () =>
        set((state) => ({
          finalStepFooterExpanded: !state.finalStepFooterExpanded,
        })),

      toggleAttemptList: (listKey) =>
        set((state) => {
          const next = new Set(state.expandedAttemptListKeys);
          if (!next.delete(listKey)) next.add(listKey);
          return { expandedAttemptListKeys: next };
        }),

      setFinalStepFooterExpanded: (expanded) =>
        set({ finalStepFooterExpanded: expanded }),

      toggleOutputCollapse: () =>
        set((state) => ({ outputCollapsed: !state.outputCollapsed })),

      toggleEditorCollapse: () =>
        set((state) => ({ editorCollapsed: !state.editorCollapsed })),

      setPromptsCollapsed: (collapsed) => set({ stepsCollapsed: collapsed }),

      setOutputCollapsed: (collapsed) => set({ outputCollapsed: collapsed }),

      setEditorCollapsed: (collapsed) => set({ editorCollapsed: collapsed }),

      toggleDiffsCollapsed: () =>
        set((state) => ({ diffsCollapsed: !state.diffsCollapsed })),

      setDiffsCollapsed: (collapsed) => set({ diffsCollapsed: collapsed }),

      expandAllDiffs: () =>
        set((state) => ({
          diffsCollapsed: false,
          diffResetVersion: state.diffResetVersion + 1,
        })),

      collapseAllDiffs: () =>
        set((state) => ({
          diffsCollapsed: true,
          diffResetVersion: state.diffResetVersion + 1,
        })),

      setUndoDialogDiffsCollapsed: (collapsed) =>
        set({ undoDialogDiffsCollapsed: collapsed }),

      // ============================================================================
      // PANEL SIZES
      // ============================================================================

      setLastDesktopSizes: (sizes) =>
        set((state) => {
          const next = { ...state.lastDesktopSizes, ...sizes };
          if (
            next.steps === state.lastDesktopSizes.steps &&
            next.output === state.lastDesktopSizes.output &&
            next.editor === state.lastDesktopSizes.editor &&
            next.settings === state.lastDesktopSizes.settings
          ) {
            return state;
          }
          return { lastDesktopSizes: next };
        }),

      setLastMobileSizes: (sizes) =>
        set((state) => {
          const next = { ...state.lastMobileSizes, ...sizes };
          if (
            next.output === state.lastMobileSizes.output &&
            next.editor === state.lastMobileSizes.editor
          ) {
            return state;
          }
          return { lastMobileSizes: next };
        }),

      // ============================================================================
      // DRAWER TOGGLES
      // ============================================================================

      togglePromptPropertiesDrawer: () =>
        set((state) => ({
          promptPropertiesDrawerOpen: !state.promptPropertiesDrawerOpen,
        })),

      openPromptPropertiesDrawer: () =>
        set({ promptPropertiesDrawerOpen: true }),

      closePromptPropertiesDrawer: () =>
        set({ promptPropertiesDrawerOpen: false }),

      setPromptPropertiesActivePage: (page) =>
        set({ promptPropertiesActivePage: page }),

      setWorkflowPropertiesActivePage: (page) =>
        set({ workflowPropertiesActivePage: page }),

      // ============================================================================
      // SETTINGS PANEL
      // ============================================================================

      toggleSettingsCollapse: () =>
        set((state) => ({ settingsCollapsed: !state.settingsCollapsed })),

      setSettingsCollapsed: (collapsed) =>
        set({ settingsCollapsed: collapsed }),

      // ============================================================================
      // OUTPUT PANEL
      // ============================================================================

      setOutputScrollTarget: (workflowId, target) =>
        set((state) => {
          const previous = state.outputScrollTargets[workflowId];
          if (areOutputScrollTargetsEqual(previous, target)) {
            return state;
          }

          return {
            outputScrollTargets: {
              ...state.outputScrollTargets,
              [workflowId]: target,
            },
          };
        }),

      toggleHiddenOutputTarget: (workflowKey, targetKey) =>
        set((state) => {
          const entry = getOutputFilterEntry(state.outputFilters, workflowKey);
          const keys = entry.hiddenTargetKeys;
          return withOutputFilter(
            state,
            workflowKey,
            stepFilterPatch(
              entry,
              updateFilterKeys(keys, [targetKey], !keys.includes(targetKey)),
              [targetKey]
            )
          );
        }),

      setOutputTargetsHidden: (workflowKey, targetKeys, hidden) =>
        set((state) => {
          const entry = getOutputFilterEntry(state.outputFilters, workflowKey);
          return withOutputFilter(
            state,
            workflowKey,
            stepFilterPatch(
              entry,
              updateFilterKeys(entry.hiddenTargetKeys, targetKeys, hidden),
              targetKeys
            )
          );
        }),

      setOutputAttemptHidden: (
        address,
        targetKey,
        attemptKey,
        presentAttemptKeys,
        hidden
      ) =>
        set((state) => {
          const entry = getOutputFilterEntry(state.outputFilters, address);
          const isStepHidden = entry.hiddenTargetKeys.includes(targetKey);
          if (isStepHidden) {
            if (hidden) return state;
            // The other attempts stay hidden, since the time the step was.
            const others = presentAttemptKeys.filter(
              (key) => key !== attemptKey
            );
            const stepHiddenAt = entry.hiddenAtMs[targetKey];
            return withOutputFilter(state, address, {
              hiddenTargetKeys: updateFilterKeys(
                entry.hiddenTargetKeys,
                [targetKey],
                false
              ),
              hiddenAttemptKeys: updateFilterKeys(
                entry.hiddenAttemptKeys,
                others,
                true
              ),
              hiddenAtMs: Object.fromEntries(
                others.map((key) => [key, stepHiddenAt])
              ),
            });
          }
          const attemptKeys = updateFilterKeys(
            entry.hiddenAttemptKeys,
            [attemptKey],
            hidden
          );
          // With no attempt left visible the whole step is hidden, so later
          // attempts start hidden too.
          const hidesStep =
            hidden &&
            presentAttemptKeys.every((key) => attemptKeys.includes(key));
          return withOutputFilter(
            state,
            address,
            hidesStep
              ? stepFilterPatch(
                  { ...entry, hiddenAttemptKeys: attemptKeys },
                  [...entry.hiddenTargetKeys, targetKey],
                  [targetKey]
                )
              : { hiddenAttemptKeys: attemptKeys }
          );
        }),

      soloOutputTargets: (workflowKey, soloTargetKeys, allPresentTargetKeys) =>
        set((state) => {
          const entry = getOutputFilterEntry(state.outputFilters, workflowKey);
          const currentKeys = entry.hiddenTargetKeys;
          const nextKeys = [...new Set(allPresentTargetKeys)].filter(
            (key) => !soloTargetKeys.includes(key)
          );
          const affectedKeys = [...allPresentTargetKeys, ...soloTargetKeys];
          const patch = stepFilterPatch(entry, nextKeys, affectedKeys);
          const isAlreadySoloed =
            currentKeys.length === nextKeys.length &&
            nextKeys.every((key) => currentKeys.includes(key)) &&
            patch.hiddenAttemptKeys?.length === entry.hiddenAttemptKeys.length;

          return withOutputFilter(
            state,
            workflowKey,
            isAlreadySoloed ? { ...patch, hiddenTargetKeys: [] } : patch
          );
        }),

      clearHiddenOutputTargets: (workflowKey) =>
        set((state) =>
          withOutputFilter(state, workflowKey, {
            hiddenTargetKeys: [],
            hiddenAttemptKeys: [],
          })
        ),

      setSubagentScope: (address, subagentScope) =>
        set((state) => withOutputFilter(state, address, { subagentScope })),
      toggleHiddenSubagent: (address, key) =>
        set((state) => {
          const keys = getOutputFilterEntry(
            state.outputFilters,
            address
          ).hiddenSubagentKeys;
          return withOutputFilter(state, address, {
            hiddenSubagentKeys: updateFilterKeys(
              keys,
              [key],
              !keys.includes(key)
            ),
          });
        }),
      setHiddenSubagents: (address, keys, hidden) =>
        set((state) =>
          withOutputFilter(state, address, {
            hiddenSubagentKeys: updateFilterKeys(
              getOutputFilterEntry(state.outputFilters, address)
                .hiddenSubagentKeys,
              keys,
              hidden
            ),
          })
        ),
      soloSubagent: (address, key, allKeys) =>
        set((state) =>
          withOutputFilter(state, address, {
            hiddenSubagentKeys: [...new Set(allKeys)].filter(
              (item) => item !== key
            ),
          })
        ),
      toggleHiddenChildOutput: (address, key) =>
        set((state) => {
          const keys = getOutputFilterEntry(
            state.outputFilters,
            address
          ).hiddenChildOutputKeys;
          return withOutputFilter(state, address, {
            hiddenChildOutputKeys: updateFilterKeys(
              keys,
              [key],
              !keys.includes(key)
            ),
          });
        }),
      setHiddenChildOutputs: (address, keys, hidden) =>
        set((state) =>
          withOutputFilter(state, address, {
            hiddenChildOutputKeys: updateFilterKeys(
              getOutputFilterEntry(state.outputFilters, address)
                .hiddenChildOutputKeys,
              keys,
              hidden
            ),
          })
        ),
      hideOutputEvent: (address, eventKey) =>
        set((state) =>
          withOutputFilter(state, address, {
            hiddenEventKeys: updateFilterKeys(
              getOutputFilterEntry(state.outputFilters, address)
                .hiddenEventKeys,
              [eventKey],
              true
            ),
          })
        ),
      toggleExpandedHiddenRun: (address, key) =>
        set((state) => {
          const entry = getOutputFilterEntry(state.outputFilters, address);
          const eventKey = eventKeyOfHiddenStub(key);
          if (eventKey !== undefined) {
            return withOutputFilter(state, address, {
              hiddenEventKeys: updateFilterKeys(
                entry.hiddenEventKeys,
                [eventKey],
                false
              ),
            });
          }
          const keys = entry.expandedHiddenRunKeys;
          return withOutputFilter(state, address, {
            expandedHiddenRunKeys: updateFilterKeys(
              keys,
              [key],
              !keys.includes(key)
            ),
          });
        }),
      // The kind-filter hook also clears its setting when calling this action.
      clearOutputFilters: (address) =>
        set((state) => withOutputFilter(state, address, EMPTY_OUTPUT_FILTER)),

      setOutputHiddenKindsDraft: (kinds) =>
        set((state) =>
          state.outputHiddenKindsDraft === kinds
            ? state
            : { outputHiddenKindsDraft: kinds }
        ),

      syncOutputEventKindsKey: (key) =>
        set((state) => {
          if (state.outputEventKindsKey === key) return state;
          return {
            outputEventKindsKey: key,
            // The first key is the starting point, not a change.
            ...(state.outputEventKindsKey === null
              ? {}
              : { outputFilterVersion: state.outputFilterVersion + 1 }),
          };
        }),

      pruneHiddenOutputTargets: (
        workflowKey,
        presentTargetKeys,
        presentSubagentKeys,
        presentChildOutputKeys,
        presentAttemptKeys
      ) =>
        set((state) => {
          const current = state.outputFilters[workflowKey];
          const hasForeignEntries = Object.keys(state.outputFilters).some(
            (key) => key !== workflowKey
          );
          if (!current)
            return hasForeignEntries
              ? withOutputFilter(state, workflowKey, {})
              : state;
          // An empty rendered output is transient during replay, so preserve all dimensions.
          if (presentTargetKeys.size === 0)
            return hasForeignEntries
              ? withOutputFilter(state, workflowKey, {})
              : state;
          const hiddenTargetKeys = current.hiddenTargetKeys.filter((key) =>
            presentTargetKeys.has(key)
          );
          // A dropped attempt key never turns into its step's key: an attempt
          // that appears later must still start visible.
          const hiddenAttemptKeys = presentAttemptKeys
            ? current.hiddenAttemptKeys.filter((key) =>
                presentAttemptKeys.has(key)
              )
            : current.hiddenAttemptKeys;
          const hiddenSubagentKeys = presentSubagentKeys
            ? current.hiddenSubagentKeys.filter((key) =>
                presentSubagentKeys.has(key)
              )
            : current.hiddenSubagentKeys;
          const hiddenChildOutputKeys = presentChildOutputKeys
            ? current.hiddenChildOutputKeys.filter((key) =>
                presentChildOutputKeys.has(key)
              )
            : current.hiddenChildOutputKeys;
          // An event of a hidden step has no row, so only its step is checked.
          const hiddenEventKeys = current.hiddenEventKeys.filter((key) =>
            [...presentTargetKeys].some((targetKey) =>
              isAttemptKeyOfTarget(key, targetKey)
            )
          );
          if (
            !hasForeignEntries &&
            hiddenTargetKeys.length === current.hiddenTargetKeys.length &&
            hiddenAttemptKeys.length === current.hiddenAttemptKeys.length &&
            hiddenSubagentKeys.length === current.hiddenSubagentKeys.length &&
            hiddenEventKeys.length === current.hiddenEventKeys.length &&
            hiddenChildOutputKeys.length ===
              current.hiddenChildOutputKeys.length
          )
            return state;
          return withOutputFilter(state, workflowKey, {
            hiddenTargetKeys,
            hiddenAttemptKeys,
            hiddenSubagentKeys,
            hiddenChildOutputKeys,
            hiddenEventKeys,
          });
        }),

      setPendingFindRequest: (request) => set({ pendingFindRequest: request }),

      requestNewWorkflowNaming: () =>
        set((state) => ({
          newWorkflowNamingRequest: state.newWorkflowNamingRequest + 1,
        })),

      setFocusModeOpen: (open) => set({ focusModeOpen: open }),

      toggleFocusMode: () =>
        set((state) => ({ focusModeOpen: !state.focusModeOpen })),

      openHistorySearch: () =>
        set({ isHistorySearchOpen: true, globalSettingsOpen: false }),

      closeHistorySearch: () =>
        set({
          isHistorySearchOpen: false,
          historySearchLoading: false,
          historySearchRebuildProgress: null,
        }),

      toggleHistorySearch: () =>
        set((state) =>
          state.isHistorySearchOpen
            ? {
                isHistorySearchOpen: false,
                historySearchLoading: false,
                historySearchRebuildProgress: null,
              }
            : { isHistorySearchOpen: true, globalSettingsOpen: false }
        ),

      setHistorySearchQuery: (query) =>
        set({
          historySearchQuery: query,
          historySearchListingId: null,
          historySearchError: null,
          historySearchTotalCount: 0,
          historySearchCountState: HISTORY_SEARCH_COUNT_STATES.EXACT,
        }),

      setHistorySearchListingId: (listingId) =>
        set({ historySearchListingId: listingId }),

      setHistorySearchDeep: (deep) =>
        set({ historySearchDeep: deep, historySearchListingId: null }),

      setHistorySearchRegex: (regex) =>
        set({
          historySearchRegex: regex,
          historySearchError: null,
          historySearchListingId: null,
        }),

      setHistorySearchError: (error) =>
        set({
          historySearchError: error,
          historySearchResults: [],
          historySearchLoading: false,
          historySearchTotalCount: 0,
          historySearchCountState: HISTORY_SEARCH_COUNT_STATES.EXACT,
          historySearchIndexState: "ready",
          historySearchRebuildProgress: null,
        }),

      setHistorySearchFilters: (filters) =>
        set({
          historySearchFilters: filters,
          historySearchListingId: null,
          historySearchResults: [],
          historySearchLoading: false,
          historySearchTotalCount: 0,
          historySearchCountState: HISTORY_SEARCH_COUNT_STATES.EXACT,
        }),

      resetHistorySearchFilters: () =>
        set({
          historySearchFilters: createDefaultHistorySearchFilters(),
          historySearchListingId: null,
          historySearchDeep: false,
          historySearchRegex: false,
          historySearchError: null,
          historySearchResults: [],
          historySearchLoading: false,
          historySearchTotalCount: 0,
          historySearchCountState: HISTORY_SEARCH_COUNT_STATES.EXACT,
        }),

      setHistorySearchResults: (results, loading, options) =>
        set((state) => {
          const offset = options?.offset;
          let nextResults: (HistorySearchResult | undefined)[];
          if (offset === undefined) {
            nextResults = [...results];
          } else {
            nextResults = [...state.historySearchResults];
            results.forEach((result, index) => {
              nextResults[offset + index] = result;
            });
          }
          return {
            historySearchResults: nextResults,
            historySearchError: null,
            historySearchLoading: loading,
            historySearchTotalCount:
              options?.totalCount ??
              (offset === undefined
                ? results.length
                : state.historySearchTotalCount),
            historySearchCountState:
              options?.countState ??
              (offset === undefined
                ? HISTORY_SEARCH_COUNT_STATES.EXACT
                : state.historySearchCountState),
            historySearchIndexState:
              options?.indexState ?? state.historySearchIndexState,
            // Progress is only known once a SEARCH_INDEX_REBUILD_PROGRESS push
            // arrives for the in-flight request; clear stale progress from a
            // prior query whenever a request starts or a response lands.
            historySearchRebuildProgress: null,
          };
        }),

      setHistorySearchRebuildProgress: (progress) =>
        set({ historySearchRebuildProgress: progress }),

      setPendingHistorySearchNavigation: (nav) =>
        set({ pendingHistorySearchNavigation: nav }),

      // ============================================================================
      // SAVE WORKFLOW DIALOG
      // ============================================================================

      openSaveWorkflowDialog: (data) =>
        set({
          saveWorkflowDialogOpen: true,
          saveWorkflowDialogData: data,
          savePathCheck: null,
          runExportDialogData: null,
        }),

      closeSaveWorkflowDialog: () =>
        set({
          saveWorkflowDialogOpen: false,
          saveWorkflowDialogData: null,
          savePathCheck: null,
        }),

      openDuplicateWorkflowDialog: (data, invoker = null) =>
        set({
          duplicateWorkflowDialogOpen: true,
          duplicateWorkflowDialogData: { ...data, invoker },
          duplicateWorkflowRequest: null,
          duplicateWorkflowError: null,
        }),

      closeDuplicateWorkflowDialog: () => {
        const invoker = get().duplicateWorkflowDialogData?.invoker;
        set({
          duplicateWorkflowDialogOpen: false,
          duplicateWorkflowDialogData: null,
          duplicateWorkflowRequest: null,
          duplicateWorkflowError: null,
        });
        if (invoker && typeof document !== "undefined") {
          invoker.focus();
        }
      },

      beginDuplicateWorkflowRequest: (request) =>
        set({
          duplicateWorkflowRequest: request,
          duplicateWorkflowError: null,
        }),

      retireDuplicateWorkflowRequest: (error) =>
        set({ duplicateWorkflowRequest: null, duplicateWorkflowError: error }),

      setDuplicateWorkflowError: (error) =>
        set({ duplicateWorkflowError: error }),

      beginSavePathCheck: (requestId, path, address) =>
        set({
          savePathCheck: {
            requestId,
            path,
            address,
            exists: false,
            checking: true,
          },
        }),

      resolveSavePathCheck: (result) =>
        set((state) => {
          const pending = state.savePathCheck;
          if (
            !state.saveWorkflowDialogOpen ||
            !pending ||
            pending.requestId !== result.requestId ||
            pending.path !== result.path ||
            !areWorkflowAddressesEqual(pending.address, result.address)
          ) {
            return state;
          }
          return { savePathCheck: { ...result, checking: false } };
        }),

      clearSavePathCheck: () => set({ savePathCheck: null }),

      openRunExportDialog: (data) => set({ runExportDialogData: data }),
      updateRunExportDialog: (requestId, update) =>
        set((state) =>
          state.runExportDialogData?.requestId === requestId
            ? {
                runExportDialogData: {
                  ...state.runExportDialogData,
                  ...update,
                },
              }
            : state
        ),
      closeRunExportDialog: () => set({ runExportDialogData: null }),
      openRunImportDialog: (data) => set({ runImportDialogData: data }),
      updateRunImportDialog: (requestId, update) =>
        set((state) =>
          state.runImportDialogData?.requestId === requestId
            ? {
                runImportDialogData: {
                  ...state.runImportDialogData,
                  ...update,
                },
              }
            : state
        ),
      closeRunImportDialog: () => set({ runImportDialogData: null }),

      // ============================================================================
      // FILE BROWSER MODAL
      // ============================================================================

      openFileBrowser: (request) => set({ fileBrowserState: request }),

      closeFileBrowser: () => set({ fileBrowserState: null }),

      setFileBrowserLastDirectory: (path) =>
        set({ fileBrowserLastDirectory: path }),

      setWorkspaceEntrySort: (sort) =>
        set((state) =>
          state.workspaceEntrySort.key === sort.key &&
          state.workspaceEntrySort.direction === sort.direction
            ? state
            : { workspaceEntrySort: { ...sort } }
        ),

      setSaveLocationSelection: (selection) =>
        set({ saveLocationSelection: selection }),

      // ============================================================================
      // NEW WORKFLOW MODAL
      // ============================================================================

      openNewWorkflowModal: ({
        templates,
        defaultTemplateId,
        defaultTemplateSource,
        openCreateTemplateForm,
      }) =>
        set({
          newWorkflowModalOpen: true,
          createWorkflowPending: false,
          openCreateTemplateForm: openCreateTemplateForm ?? false,
          templates,
          defaultTemplateId: defaultTemplateId ?? "blank",
          defaultTemplateConfirmedId: defaultTemplateId ?? "blank",
          defaultTemplateSource:
            defaultTemplateSource ?? TEMPLATE_VARIABLE_DEFAULT_SOURCES.TEMPLATE,
          currentTemplate:
            templates.find((t) => t.id === (defaultTemplateId ?? "blank")) ??
            null,
        }),

      closeNewWorkflowModal: () =>
        set({
          newWorkflowModalOpen: false,
          createWorkflowPending: false,
          openCreateTemplateForm: false,
          currentTemplate: null,
        }),

      setCreateWorkflowPending: (pending) =>
        set({ createWorkflowPending: pending }),

      setCurrentTemplate: (template) => set({ currentTemplate: template }),

      setDefaultTemplateId: (id) => set({ defaultTemplateId: id }),
      setDefaultTemplateConfirmedId: (id) =>
        set({ defaultTemplateConfirmedId: id }),
      setDefaultTemplateSource: (source) =>
        set({ defaultTemplateSource: source }),
      setLastSavedTemplateScope: (scope) =>
        set({ lastSavedTemplateScope: scope }),
      setTemplateVariableDefaultsSaved: (saved) =>
        set({ templateVariableDefaultsSaved: saved }),

      setTemplates: (templates) => set({ templates }),
      setTemplateCatalog: (templateCatalog) => set({ templateCatalog }),

      setTemplateFileSelection: (selection) =>
        set({ templateFileSelection: selection }),

      setCustomTemplateCreated: (result) =>
        set({ customTemplateCreated: result }),

      // ============================================================================
      // RECENT WORKFLOWS
      // ============================================================================

      setHostTimeZone: (timeZone) => set({ hostTimeZone: timeZone }),

      setRecentWorkflows: (workflows, seq) =>
        set((state) => {
          if (seq === undefined) {
            return { recentWorkflows: workflows, recentWorkflowsLoaded: true };
          }
          if (seq < state.recentWorkflowsListSeq) {
            return state;
          }
          const newerRows = state.recentWorkflows.filter(
            (workflow) =>
              (state.recentWorkflowRowSeqs[workflow.address.workflowKey] ?? 0) >
              seq
          );
          const newerKeys = new Set(
            newerRows.map((workflow) => workflow.address.workflowKey)
          );
          return {
            recentWorkflows: [
              ...workflows.filter(
                (workflow) => !newerKeys.has(workflow.address.workflowKey)
              ),
              ...newerRows,
            ],
            recentWorkflowsLoaded: true,
            recentWorkflowsListSeq: seq,
            recentWorkflowRowSeqs: Object.fromEntries(
              Object.entries(state.recentWorkflowRowSeqs).filter(
                ([, rowSeq]) => rowSeq > seq
              )
            ),
          };
        }),

      upsertRecentWorkflow: (workflow, seq) =>
        set((state) => {
          const workflowKey = workflow.address.workflowKey;
          if (
            seq <= state.recentWorkflowsListSeq ||
            seq <= (state.recentWorkflowRowSeqs[workflowKey] ?? 0)
          ) {
            return state;
          }
          const index = state.recentWorkflows.findIndex(
            (existing) => existing.address.workflowKey === workflowKey
          );
          return {
            recentWorkflows:
              index === -1
                ? [...state.recentWorkflows, workflow]
                : state.recentWorkflows.map((existing, i) =>
                    i === index ? workflow : existing
                  ),
            recentWorkflowRowSeqs: {
              ...state.recentWorkflowRowSeqs,
              [workflowKey]: seq,
            },
          };
        }),

      updateRecentWorkflowFromSummary: (summary) =>
        set((state) => {
          if (!summary.workflowKey) return state;
          let changed = false;
          const recentWorkflows = state.recentWorkflows.map((workflow) => {
            if (workflow.address.workflowKey !== summary.workflowKey) {
              return workflow;
            }
            changed = true;
            return {
              ...workflow,
              executionState: summary.executionState,
              totalSteps: summary.totalSteps,
              tokenTotals: summary.tokenTotals ?? workflow.tokenTotals,
              // Ticking while live, but a live lineage is listed under
              // Running; once it settles this is the frozen run time.
              activeExecutionMs:
                summary.executionTimeMs ?? workflow.activeExecutionMs,
              worktree: summary.worktree ?? workflow.worktree,
              lastModifiedAt: Math.max(
                workflow.lastModifiedAt ?? 0,
                summary.completedAt ?? summary.startedAt ?? 0
              ),
            };
          });
          return changed ? { recentWorkflows } : state;
        }),

      setRecentWorkflowSchedule: (workflowKey, schedule) =>
        set((state) => ({
          recentWorkflows: state.recentWorkflows.map((workflow) =>
            workflow.address.workflowKey === workflowKey
              ? {
                  ...workflow,
                  schedule,
                  scheduleNextRunAt: undefined,
                  scheduleOnOtherHost: false,
                }
              : workflow
          ),
        })),

      clearRecentWorkflowSchedule: (workflowKey) =>
        set((state) => ({
          recentWorkflows: state.recentWorkflows.map((workflow) => {
            if (workflow.address.workflowKey !== workflowKey) return workflow;
            const {
              schedule: _schedule,
              scheduleNextRunAt: _nextRunAt,
              scheduleLastMissedAt: _lastMissedAt,
              scheduleOnOtherHost: _otherHost,
              ...rest
            } = workflow;
            return rest;
          }),
        })),

      toggleRecentWorkflowsDropdown: () =>
        set((state) => ({
          recentWorkflowsDropdownOpen: !state.recentWorkflowsDropdownOpen,
        })),

      closeRecentWorkflowsDropdown: () =>
        set({ recentWorkflowsDropdownOpen: false }),

      // ============================================================================
      // MULTI-WORKFLOW SUPPORT
      // ============================================================================

      // Every mutation of `loadedWorkflows` reconciles the observed-running
      // ledger from the resulting list, so the two can never drift apart.
      setLoadedWorkflows: (workflows) =>
        set((state) => {
          const pendingByKey = new Map<WorkflowKey, OutputTab>(
            state.pendingOutputTabs.map(
              ({ workflowKey, tab }) => [workflowKey, tab] as const
            )
          );
          const activeOutputTabs = { ...state.activeOutputTabs };
          for (const workflow of workflows) {
            if (!workflow.workflowKey) continue;
            const tab = pendingByKey.get(workflow.workflowKey);
            if (tab) activeOutputTabs[workflow.id] = tab;
            pendingByKey.delete(workflow.workflowKey);
          }
          return {
            loadedWorkflows: workflows,
            observedRunningWorkflowIds: reconcileObservedRunning(
              state.observedRunningWorkflowIds,
              workflows
            ),
            activeOutputTabs,
            pendingOutputTabs: [...pendingByKey].map(([workflowKey, tab]) => ({
              workflowKey,
              tab,
            })),
          };
        }),

      addLoadedWorkflow: (workflow) =>
        set((state) => {
          const loadedWorkflows = [
            ...state.loadedWorkflows.filter((w) => w.id !== workflow.id),
            workflow,
          ];
          const pending = state.pendingOutputTabs.find(
            (item) => item.workflowKey === workflow.workflowKey
          );
          return {
            loadedWorkflows,
            observedRunningWorkflowIds: reconcileObservedRunning(
              state.observedRunningWorkflowIds,
              loadedWorkflows
            ),
            activeOutputTabs: pending
              ? { ...state.activeOutputTabs, [workflow.id]: pending.tab }
              : state.activeOutputTabs,
            pendingOutputTabs: pending
              ? state.pendingOutputTabs.filter(
                  (item) => item.workflowKey !== workflow.workflowKey
                )
              : state.pendingOutputTabs,
          };
        }),

      removeLoadedWorkflow: (workflowId) =>
        set((state) => {
          const loadedWorkflows = state.loadedWorkflows.filter(
            (w) => w.id !== workflowId
          );
          return {
            loadedWorkflows,
            observedRunningWorkflowIds: reconcileObservedRunning(
              state.observedRunningWorkflowIds,
              loadedWorkflows
            ),
          };
        }),

      updateLoadedWorkflow: (workflow) =>
        set((state) => {
          const loadedWorkflows = state.loadedWorkflows.map((w) =>
            w.id === workflow.id ? workflow : w
          );
          return {
            loadedWorkflows,
            observedRunningWorkflowIds: reconcileObservedRunning(
              state.observedRunningWorkflowIds,
              loadedWorkflows
            ),
          };
        }),

      setActiveWorkflowId: (id) => set({ activeWorkflowId: id }),

      setActiveWorkflowWorkingFilePath: (path) =>
        set({ activeWorkflowWorkingFilePath: path }),

      setWorkspaceWorktreeOwnership: (ownership) =>
        set({ workspaceWorktreeOwnership: ownership }),

      setViewingDeletedWorkflow: (value) =>
        set({ viewingDeletedWorkflow: value }),

      toggleRunBannerPinned: () =>
        set((state) => ({ runBannerPinned: !state.runBannerPinned })),

      toggleStepHeaderPinned: () =>
        set((state) => ({ stepHeaderPinned: !state.stepHeaderPinned })),

      // Called on scroll; only a change in membership may notify subscribers.
      setOutputInViewTargetKeys: (keys, readingTargetKey = keys[0] ?? null) =>
        set((state) => {
          const sameKeys =
            state.outputInViewTargetKeys.length === keys.length &&
            state.outputInViewTargetKeys.every(
              (key, index) => key === keys[index]
            );
          if (sameKeys && state.outputReadingTargetKey === readingTargetKey) {
            return state;
          }
          return {
            // Unchanged membership keeps its identity for its subscribers.
            outputInViewTargetKeys: sameKeys
              ? state.outputInViewTargetKeys
              : keys,
            outputReadingTargetKey: readingTargetKey,
          };
        }),

      // ============================================================================
      // LOADING STATE
      // ============================================================================

      setLoading: (loading, message) =>
        set({
          isLoading: loading,
          loadingMessage: loading ? (message ?? null) : null,
        }),

      // ============================================================================
      // TOAST NOTIFICATIONS
      // ============================================================================

      enqueueToast: (toast) =>
        set((state) => {
          if (!meetsToastLevel(toast.severity, selectToastLevel()))
            return state;

          if (
            toast.dedupeKey &&
            state.toastQueue.some(
              (queuedToast) => queuedToast.dedupeKey === toast.dedupeKey
            )
          ) {
            return state;
          }

          const item: ToastItem = {
            ...toast,
            id: toast.id ?? `toast-${++toastSequence}`,
            createdAt: toast.createdAt ?? Date.now(),
          };
          return {
            toastQueue: [...state.toastQueue, item].slice(-TOAST_QUEUE_LIMIT),
          };
        }),

      dismissToast: (id) =>
        set((state) => ({
          toastQueue: state.toastQueue.filter((toast) => toast.id !== id),
        })),

      clearToasts: () => set({ toastQueue: [] }),

      showToast: (message, severity = USER_FEEDBACK_SEVERITY.INFO, options) =>
        set((state) => {
          if (!meetsToastLevel(severity, selectToastLevel())) return state;

          if (
            options?.dedupeKey &&
            state.toastQueue.some(
              (toast) => toast.dedupeKey === options.dedupeKey
            )
          ) {
            return state;
          }
          const item: ToastItem = {
            id: `toast-${++toastSequence}`,
            message,
            severity,
            createdAt: Date.now(),
            ...options,
          };
          return {
            toastQueue: [...state.toastQueue, item].slice(-TOAST_QUEUE_LIMIT),
          };
        }),

      // Kept for existing callers while the queue API is adopted incrementally.
      hideToast: () => set({ toastQueue: [] }),
      setHarnessDetectionRetryResult: (result) =>
        set({ harnessDetectionRetryResult: result }),

      setContentPreviewModal: (modal) => set({ contentPreviewModal: modal }),

      setSuffixEditConfirmation: (confirmation) =>
        set({ suffixEditConfirmation: confirmation }),

      // ============================================================================
      // TERMINAL TAB STATE
      // ============================================================================

      setActiveOutputTab: (workflowId: string, tab: OutputTab) =>
        set((state) => ({
          activeOutputTabs: { ...state.activeOutputTabs, [workflowId]: tab },
        })),

      forceOutputTabForWorkflow: (workflowKey, tab) =>
        set((state) => {
          const targetIds = state.loadedWorkflows
            .filter((workflow) => workflow.workflowKey === workflowKey)
            .map((workflow) => workflow.id);
          if (targetIds.length > 0) {
            const activeOutputTabs = { ...state.activeOutputTabs };
            for (const id of targetIds) activeOutputTabs[id] = tab;
            return { activeOutputTabs };
          }
          return {
            pendingOutputTabs: [
              ...state.pendingOutputTabs.filter(
                (pending) => pending.workflowKey !== workflowKey
              ),
              { workflowKey, tab },
            ],
          };
        }),

      setTerminalSessionActive: (workflowId: string, active: boolean) =>
        set((state) => {
          const next = new Set(state.terminalActiveWorkflows);
          if (active) {
            next.add(workflowId);
          } else {
            next.delete(workflowId);
          }
          return { terminalActiveWorkflows: next };
        }),

      // ============================================================================
      // TERMINAL SESSION RAIL LAYOUT
      // ============================================================================

      setTerminalRailCollapsed: (collapsed) =>
        set({ terminalRailCollapsed: collapsed }),

      setTerminalRailSizePx: (px) => set({ terminalRailSizePx: px }),

      // ============================================================================
      // RUN HISTORY VIEW
      // ============================================================================

      setHistoryView: () => set({ isViewingHistory: true }),

      clearHistoryView: () => set({ isViewingHistory: false }),

      // Adding a field here means adding it to `RunViewLoadRollback` too —
      // that type is the snapshot `requestRunViewLoad` takes so an unanswered
      // request can be undone, and a field missing from it stays stranded on
      // the workflow that never loaded.
      setDisplayedRunView: (
        address,
        summaries,
        executionRunRef,
        revisions,
        pendingRewind,
        runDirectory,
        isSystemGenerated
      ) =>
        set((state) => ({
          ...childChangesPatchForAddress(state, address),
          displayedViewAddress: address,
          displayedRunDirectory: runDirectory ?? null,
          executionRunRef: executionRunRef ?? null,
          displayedDefinitionRevision: revisions?.definitionRevision ?? null,
          displayedDescriptorRevision: mergeDescriptorRevision(
            state,
            address,
            revisions?.descriptorRevision ?? null
          ),
          pendingRewind: pendingRewind ?? null,
          runSummaries: summaries,
          isViewingHistory: isRunShown(address, topInlineFrameMode(state)),
          viewedLineageIsSystemGenerated: isSystemGenerated ?? false,
        })),

      // Address + revisions, plus one cross-lineage coherence guard. Ordinary
      // same-lineage edits retain their run summaries and history framing.
      // After FILE_SELECTED/SESSION_RESTORED clears the old address, however,
      // the next identity may belong to a different lineage; summaries carry
      // their own workflowKey, so discard them instead of attaching phantom
      // runs (and the old execution/rewind state) to the new address.
      setDisplayedViewIdentity: (
        address,
        definitionRevision,
        descriptorRevision,
        runDirectory,
        isSystemGenerated
      ) =>
        set((state) => {
          const summariesBelongToAddress = areRunSummariesForLineage(
            state.runSummaries,
            address
          );
          return {
            ...childChangesPatchForAddress(state, address),
            displayedViewAddress: address,
            displayedRunDirectory: runDirectory ?? null,
            displayedDefinitionRevision: definitionRevision,
            displayedDescriptorRevision: mergeDescriptorRevision(
              state,
              address,
              descriptorRevision
            ),
            // A SESSION_RESTORED replay (sent right after this identity's
            // RUN_VIEW_LOADED when binding a client to a live/retired
            // instance — see WorkflowOrchestrator.replayWorkflowStateTo)
            // resets viewedLineageIsSystemGenerated to false via
            // applyWorkflowChange() before this identity re-publish runs.
            // Restore it here so a running system-generated lineage doesn't
            // silently lose its read-only lockdown.
            viewedLineageIsSystemGenerated: isSystemGenerated ?? false,
            ...(summariesBelongToAddress
              ? {}
              : {
                  runSummaries: [],
                  executionRunRef: null,
                  pendingRewind: null,
                }),
          };
        }),

      // Descriptor knowledge only, and only for the address the client is
      // already displaying. This is how a snapshot whose *definition* portion
      // is stale (and therefore ignored) still contributes its newer lineage
      // revision instead of leaving run-lifecycle actions armed with a
      // superseded one.
      adoptDescriptorRevision: (address, descriptorRevision) =>
        set((state) =>
          areWorkflowAddressesEqual(address, state.displayedViewAddress)
            ? {
                displayedDescriptorRevision: mergeDescriptorRevision(
                  state,
                  address,
                  descriptorRevision
                ),
              }
            : state
        ),

      // The live execution reached a terminal state. Nothing else refreshes the
      // addressed snapshot at that moment, so without this the client keeps an
      // `executionRunRef` whose summary still reads "running" and the header
      // stays stuck on the active Pause/Stop controls instead of offering
      // Re-run. Folding the terminal state into that run's own summary keeps the
      // run panel honest until the next RUN_VIEW_LOADED replaces it.
      markExecutionRunFinished: (executionState) =>
        set((state) =>
          state.executionRunRef === null
            ? state
            : {
                executionRunRef: null,
                runSummaries: state.runSummaries.map((summary) =>
                  summary.runRef === state.executionRunRef
                    ? { ...summary, executionState }
                    : summary
                ),
              }
        ),

      // The mirror of markExecutionRunFinished: execution began on the run the
      // client is already displaying (a continuation or append on an
      // already-viewed run, not a fresh draft promotion). The backend's own
      // run-view refresh for this transition (`syncExecutingRunViews`) only
      // targets clients still addressed at the lineage's *draft* — a client
      // already addressed at the run being continued is not among its
      // targets, so `executionRunRef` and this run's cached summary would
      // otherwise keep reading their pre-continuation values (often
      // "completed"/"idle") until the run finishes and an unrelated refresh
      // happens to correct them. Setting both optimistically here is what
      // makes RunSummaryBanner and the run panel show "Running" immediately
      // instead of lagging for the run's entire duration.
      markExecutionRunStarted: () =>
        set((state) => {
          if (
            state.displayedViewAddress?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN
          )
            return state;
          const runRef = state.displayedViewAddress.runRef;
          if (
            state.executionRunRef !== null &&
            state.executionRunRef !== runRef
          )
            return state;
          if (state.executionRunRef === runRef) return state;
          return {
            executionRunRef: runRef,
            runSummaries: state.runSummaries.map((summary) =>
              summary.runRef === runRef
                ? {
                    ...summary,
                    executionState: EXECUTION_STATES.RUNNING,
                    endReason: undefined,
                    stopReason: undefined,
                  }
                : summary
            ),
          };
        }),

      updateRunSummaryWorktree: (runRef, worktree) =>
        set((state) => ({
          runSummaries: state.runSummaries.map((summary) =>
            summary.runRef === runRef ? { ...summary, worktree } : summary
          ),
        })),

      applyShownRunSummaryUpdate: ({ run, isChildRun, summary, runWarnings }) =>
        set((state) => {
          const targetRun =
            run ??
            shownRunAddressOfView(state.appliedViewAddress, state.inlineFrames);
          const patch: Partial<UiState> = {};
          if (summary) {
            if (isChildRun) {
              patch.shownRunSummary = summary;
            } else if (
              !state.displayedViewAddress ||
              state.displayedViewAddress.workflowKey === summary.workflowKey
            ) {
              patch.runSummaries = mergeRunSummaryEntry(
                state.runSummaries,
                summary
              );
            }
          }
          if (runWarnings !== undefined) {
            patch.runWarnings = runWarnings;
          }
          const rollback = state.runViewLoadRollback;
          if (rollback) {
            const rollbackShown = shownRunAddressOfView(
              rollback.displayedViewAddress,
              state.inlineFrames
            );
            const rollbackMatchesRun =
              Boolean(targetRun && rollbackShown) &&
              isSameRunAddress(rollbackShown!, targetRun!);
            let nextRollback = rollback;
            if (summary) {
              if (isChildRun) {
                if (rollbackMatchesRun) {
                  nextRollback = { ...nextRollback, shownRunSummary: summary };
                }
              } else if (
                rollback.displayedViewAddress?.workflowKey ===
                summary.workflowKey
              ) {
                nextRollback = {
                  ...nextRollback,
                  runSummaries: mergeRunSummaryEntry(
                    nextRollback.runSummaries,
                    summary
                  ),
                };
              }
            }
            if (runWarnings !== undefined && rollbackMatchesRun) {
              nextRollback = { ...nextRollback, runWarnings };
            }
            if (nextRollback !== rollback) {
              patch.runViewLoadRollback = nextRollback;
            }
          }
          return Object.keys(patch).length > 0 ? patch : state;
        }),

      markViewAddressApplied: (address, definitionRevision) =>
        set({
          appliedViewAddress: address,
          appliedDefinitionRevision: definitionRevision,
        }),

      markAppliedDefinitionRevision: (definitionRevision) =>
        set((state) => ({
          appliedDefinitionRevision:
            state.appliedDefinitionRevision === null
              ? definitionRevision
              : Math.max(state.appliedDefinitionRevision, definitionRevision),
        })),

      setDefinitionChangedOutside: (value) =>
        set({ definitionChangedOutside: value }),

      setChildChangeHistory: (key, history) =>
        set((state) => {
          const { [key]: _replaced, ...rest } = state.childChangeHistories;
          const keys = Object.keys(rest).slice(
            -(CHILD_CHANGE_HISTORY_LIMIT - 1)
          );
          return {
            childChangeHistories: {
              ...Object.fromEntries(keys.map((k) => [k, rest[k]])),
              [key]: history,
            },
          };
        }),
      openChildChangesDialog: (run, requestId, name) =>
        set({ childChangesDialog: { run, requestId, name } }),
      closeChildChangesDialog: () => set({ childChangesDialog: null }),
      beginStepChildRuns: (requestId) =>
        set({ stepChildRuns: { requestId, entries: null } }),
      setStepChildRuns: (requestId, entries) =>
        set((state) =>
          state.stepChildRuns?.requestId === requestId
            ? { stepChildRuns: { requestId, entries } }
            : {}
        ),
      removeStepChildRun: (run) =>
        set((state) => {
          const current = state.stepChildRuns;
          if (!current?.entries) return {};
          const key = childPathKey(run.child);
          return {
            stepChildRuns: {
              ...current,
              entries: current.entries.filter(
                (entry) =>
                  entry.runRef !== run.runRef ||
                  childPathKey(entry.child) !== key
              ),
            },
          };
        }),
      clearStepChildRuns: () => set({ stepChildRuns: null }),

      setInlineProjectionView: ({
        frames,
        base,
        baseLabel,
        readOnly,
        notice,
        epochKey,
      }) =>
        set({
          inlineFrames: frames,
          inlineProjectionBase: base,
          inlineBaseLabel: baseLabel ?? null,
          inlineProjectionReadOnly: readOnly,
          inlineProjectionNotice: notice,
          inlineEpochKey: epochKey,
        }),

      markInlineFramesCommitted: (committed) =>
        set((state) => {
          const frames = state.inlineFrames.map((frame) => {
            const named = committed.find(
              (entry) => entry.depth === frame.depth
            );
            if (!named) return frame;
            const { pending: _pending, ...rest } = frame;
            void _pending;
            return { ...rest, address: named.address, committed: true };
          });
          const top = frames[frames.length - 1];
          const topCommitted = committed.some(
            (entry) => entry.depth === top?.depth
          );
          return {
            inlineFrames: frames,
            inlineProjectionBase:
              committed[0]?.address.base ?? state.inlineProjectionBase,
            // Still the same frame: its new address must not read as a new epoch.
            ...(topCommitted && top
              ? { inlineEpochKey: inlineFrameEpochKey(top) }
              : {}),
          };
        }),

      setInlineCommitFailure: (failure) =>
        set({ inlineCommitFailure: failure }),

      clearInlineProjection: (notice = null) =>
        set({
          inlineFrames: [],
          inlineProjectionBase: null,
          inlineBaseLabel: null,
          inlineProjectionReadOnly: null,
          inlineProjectionNotice: notice,
          inlineCommitFailure: null,
          inlineEpochKey: null,
        }),

      requestRunViewLoad: (
        address,
        summaries,
        executionRunRef,
        targetWorkflowName
      ) => {
        runViewRequestSequence += 1;
        const requestId = `run-view-${Date.now()}-${runViewRequestSequence}`;
        // Optimistic carry-over is only meaningful inside one lineage. Carrying
        // the previous workflow's summaries and executionRunRef across a
        // workflow switch built a header address out of the new workflowKey and
        // the old run — so Stop targeted a run that lineage does not own and
        // silently did nothing.
        const previous = get();
        const sameLineage =
          previous.displayedViewAddress?.workflowKey === address.workflowKey;
        // Captured before the optimistic move, so a request that is never
        // answered can be undone rather than left half-applied.
        const rollback: RunViewLoadRollback = {
          displayedViewAddress: previous.displayedViewAddress,
          displayedRunDirectory: previous.displayedRunDirectory,
          runSummaries: previous.runSummaries,
          executionRunRef: previous.executionRunRef,
          displayedDefinitionRevision: previous.displayedDefinitionRevision,
          displayedDescriptorRevision: previous.displayedDescriptorRevision,
          pendingRewind: previous.pendingRewind,
          isViewingHistory: previous.isViewingHistory,
          viewedLineageIsSystemGenerated:
            previous.viewedLineageIsSystemGenerated,
          childRunRows: previous.childRunRows,
          runWarnings: previous.runWarnings,
          resolvedWorkflowSources: previous.resolvedWorkflowSources,
          shownRunSummary: previous.shownRunSummary,
          shownRunBoundLive: previous.shownRunBoundLive,
        };
        // Child rows and the shown child summary describe the run on screen and
        // are matched to steps by stepId, so they must not outlive the address
        // they were read for: until the new snapshot arrives they would attach
        // to the new run's steps.
        const addressChanged = !areWorkflowAddressesEqual(
          previous.displayedViewAddress,
          address
        );
        get().setDisplayedRunView(
          address,
          sameLineage ? summaries : [],
          sameLineage ? executionRunRef : undefined
        );
        set({
          pendingRunViewRequestId: requestId,
          retiredRunViewRequestId: null,
          pendingRunViewAddress: address,
          runViewLoadRetrying: false,
          runViewLoadRollback: rollback,
          ...(addressChanged
            ? {
                childRunRows: [],
                runWarnings: [],
                resolvedWorkflowSources: {},
                shownRunSummary: null,
                shownRunBoundLive: false,
              }
            : {}),
          // A cross-lineage request is a workflow switch: until its snapshot
          // arrives the panels still render the previous workflow, so record
          // the target for instant header feedback and the switch overlay.
          // Same-lineage loads (run panel) keep the panels they refine.
          pendingRunViewSwitch: sameLineage
            ? null
            : { requestId, workflowName: targetWorkflowName ?? null, address },
        });
        return requestId;
      },

      clearPendingRunViewLoad: () =>
        set({
          pendingRunViewRequestId: null,
          pendingRunViewAddress: null,
          pendingRunViewSwitch: null,
          runViewLoadRetrying: false,
          runViewLoadRollback: null,
        }),

      markRunViewLoadRetrying: () => set({ runViewLoadRetrying: true }),

      rollbackRunViewLoad: () =>
        set((state) => {
          const rollback = state.runViewLoadRollback;
          const retired = {
            pendingRunViewRequestId: null,
            retiredRunViewRequestId: state.pendingRunViewRequestId,
            pendingRunViewAddress: null,
            pendingRunViewSwitch: null,
            runViewLoadRetrying: false,
            runViewLoadRollback: null,
          };
          if (!rollback) return retired;
          return {
            ...childChangesPatchForAddress(
              state,
              rollback.displayedViewAddress
            ),
            ...rollback,
            ...retired,
            // Restored verbatim, including the descriptor revision: while a
            // request is pending, WORKFLOW_VIEW_IDENTITY only accepts the
            // address being switched *to*, so the previous address's revisions
            // cannot have advanced behind this snapshot's back.
            //
            // The restored address's content is resident but not necessarily
            // whole — navigateToWorkflowAddress clears history outputs up front
            // when the target is the executing run of the displayed lineage.
            // Dropping the applied marker keeps a click on the workflow we just
            // returned to a real reload instead of the inert no-op the
            // displayed/applied short-circuit would otherwise make it.
            appliedViewAddress: null,
            appliedDefinitionRevision: null,
          };
        }),

      // ============================================================================
      // DROPDOWN HIDE FEATURE
      // ============================================================================

      // Hiding and unhiding each move the value between the two lists, so
      // the latest choice wins over the option's hidden-by-default flag.
      hideDropdownOption: (namespace, value) =>
        set((state) => ({
          hiddenDropdownOptions: addNamespaceValue(
            state.hiddenDropdownOptions,
            namespace,
            value
          ),
          shownDropdownOptions: removeNamespaceValue(
            state.shownDropdownOptions,
            namespace,
            value
          ),
        })),

      unhideDropdownOption: (namespace, value) =>
        set((state) => ({
          hiddenDropdownOptions: removeNamespaceValue(
            state.hiddenDropdownOptions,
            namespace,
            value
          ),
          shownDropdownOptions: addNamespaceValue(
            state.shownDropdownOptions,
            namespace,
            value
          ),
        })),

      // Back to defaults: nothing the user hid, nothing they unhid.
      clearHiddenDropdownOptions: (namespace) =>
        set((state) => ({
          hiddenDropdownOptions: {
            ...state.hiddenDropdownOptions,
            [namespace]: [],
          },
          shownDropdownOptions: {
            ...state.shownDropdownOptions,
            [namespace]: [],
          },
        })),

      // ============================================================================
      // FOOTER QUICK PICKER
      // ============================================================================

      setFooterOpenPicker: (picker) => set({ footerOpenPicker: picker }),

      // ============================================================================
      // MOBILE DRAWER
      // ============================================================================

      toggleMobileSteps: () =>
        set((state) => ({ mobileStepsOpen: !state.mobileStepsOpen })),

      setMobileStepsMode: (mode) => set({ mobileStepsMode: mode }),

      toggleMobileWorkflowProps: () =>
        set((state) => ({
          mobileWorkflowPropsOpen: !state.mobileWorkflowPropsOpen,
        })),

      closeMobileSteps: () => set({ mobileStepsOpen: false }),

      closeMobileWorkflowProps: () => set({ mobileWorkflowPropsOpen: false }),

      revealWorkflowVariable: (name, { mobile }) =>
        set((state) => ({
          workflowVariableRevealRequest: {
            name,
            nonce: (state.workflowVariableRevealRequest?.nonce ?? 0) + 1,
          },
          ...(mobile
            ? { mobileWorkflowPropsOpen: true }
            : { settingsCollapsed: false }),
        })),

      clearWorkflowVariableRevealRequest: () =>
        set({ workflowVariableRevealRequest: null }),

      revealConditionPresets: (name, { mobile }) =>
        set((state) => ({
          conditionPresetRevealRequest: {
            name,
            nonce: (state.conditionPresetRevealRequest?.nonce ?? 0) + 1,
          },
          ...(mobile
            ? { mobileWorkflowPropsOpen: true }
            : { settingsCollapsed: false }),
        })),
      clearConditionPresetRevealRequest: () =>
        set({ conditionPresetRevealRequest: null }),

      revealWorktreePresets: (name, { mobile }) =>
        set((state) => ({
          worktreePresetRevealRequest: {
            name,
            nonce: (state.worktreePresetRevealRequest?.nonce ?? 0) + 1,
          },
          ...(mobile
            ? { mobileWorkflowPropsOpen: true }
            : { settingsCollapsed: false }),
        })),
      clearWorktreePresetRevealRequest: () =>
        set({ worktreePresetRevealRequest: null }),

      openWorkflowPropertiesPage: (page, { mobile }) =>
        set({
          workflowPropertiesActivePage: page,
          ...(mobile
            ? { mobileWorkflowPropsOpen: true }
            : { settingsCollapsed: false }),
        }),

      requestPickerShortcut: (target, { mobile }) =>
        set((state) => ({
          pickerShortcutRequest: {
            target,
            nonce: (state.pickerShortcutRequest?.nonce ?? 0) + 1,
            issuedAt: Date.now(),
          },
          ...(PICKER_SHORTCUT_BINDINGS[target].shift
            ? {}
            : mobile
              ? { mobileWorkflowPropsOpen: true }
              : { settingsCollapsed: false }),
        })),

      clearPickerShortcutRequest: (nonce) =>
        set((state) =>
          state.pickerShortcutRequest?.nonce === nonce
            ? { pickerShortcutRequest: null }
            : {}
        ),

      // ============================================================================
      // GLOBAL SETTINGS DRAWER
      // ============================================================================

      toggleGlobalSettings: () =>
        set((state) => ({
          globalSettingsOpen: !state.globalSettingsOpen,
          isHistorySearchOpen: false,
          historySearchLoading: false,
        })),

      closeGlobalSettings: () => set({ globalSettingsOpen: false }),

      setGlobalSettingsTab: (tab) => set({ globalSettingsActiveTab: tab }),

      revealGlobalSetting: ({ id, tab, page }) =>
        set((state) => ({
          globalSettingsOpen: true,
          globalSettingsActiveTab: tab,
          isHistorySearchOpen: false,
          historySearchLoading: false,
          globalSettingsRevealRequest: {
            id,
            page,
            nonce: (state.globalSettingsRevealRequest?.nonce ?? 0) + 1,
          },
        })),

      clearGlobalSettingsRevealRequest: () =>
        set({ globalSettingsRevealRequest: null }),

      closeFullscreenDrawers: () =>
        set({
          globalSettingsOpen: false,
          isHistorySearchOpen: false,
          historySearchLoading: false,
          historySearchRebuildProgress: null,
        }),

      // ============================================================================
      // STARTUP OVERLAY
      // ============================================================================

      setStartupReady: (ready) =>
        set({
          startupReady: ready,
          ...(ready
            ? {
                devRestarting: false,
                workspaceFolderRequired: false,
                workspaceInitRequired: false,
                showLayoutPreference: false,
              }
            : {}),
        }),
      setDevRestarting: (restarting) =>
        set({ devRestarting: restarting, startupReady: !restarting }),

      setWorkspaceFolderRequired: (required) =>
        set({ workspaceFolderRequired: required }),

      setWorkspaceInitRequired: (required) =>
        set({ workspaceInitRequired: required }),

      setShowLayoutPreference: (show) => set({ showLayoutPreference: show }),

      setMyClientId: (clientId) => set({ myClientId: clientId }),

      setUxSnapshotButtonVisible: (visible) =>
        set({ uxSnapshotButtonVisible: visible }),

      setUxSnapshotStatus: (status) => set({ uxSnapshotStatus: status }),

      // ============================================================================
      // RESET
      // ============================================================================

      resetUi: () =>
        set({
          // Reset non-persisted state
          saveWorkflowDialogOpen: false,
          saveWorkflowDialogData: null,
          savePathCheck: null,
          duplicateWorkflowDialogOpen: false,
          duplicateWorkflowDialogData: null,
          duplicateWorkflowRequest: null,
          duplicateWorkflowError: null,
          fileBrowserState: null,
          promptPropertiesDrawerOpen: false,
          newWorkflowModalOpen: false,
          createWorkflowPending: false,
          openCreateTemplateForm: false,
          viewingDeletedWorkflow: null,
          viewedLineageIsSystemGenerated: false,
          templates: [],
          templateCatalog: [],
          currentTemplate: null,
          focusModeOpen: false,
          isHistorySearchOpen: false,
          historySearchResults: [],
          historySearchQuery: "",
          historySearchDeep: false,
          historySearchRegex: false,
          historySearchError: null,
          historySearchLoading: false,
          historySearchTotalCount: 0,
          historySearchCountState: HISTORY_SEARCH_COUNT_STATES.EXACT,
          historySearchIndexState: "ready",
          historySearchRebuildProgress: null,
          historySearchFilters: createDefaultHistorySearchFilters(),
          pendingHistorySearchNavigation: null,
          pendingFindRequest: null,
          workflowVariableRevealRequest: null,
          conditionPresetRevealRequest: null,
          worktreePresetRevealRequest: null,
          globalSettingsRevealRequest: null,
          pickerShortcutRequest: null,
          recentWorkflows: [],
          recentWorkflowsLoaded: false,
          recentWorkflowsListSeq: 0,
          recentWorkflowRowSeqs: {},
          recentWorkflowsDropdownOpen: false,
          workspaceWorktreeOwnership: null,
          isLoading: false,
          loadingMessage: null,
          outputScrollTargets: {},
          outputFilters: {},
          outputFilterVersion: initialState.outputFilterVersion,
          toastQueue: [],
          footerOpenPicker: null,
          suffixEditConfirmation: null,
          contentPreviewModal: null,
          harnessDetectionRetryResult: null,
          childRunRows: [],
          runWarnings: [],
          resolvedWorkflowSources: {},
          inlineFrames: [],
          inlineProjectionBase: null,
          inlineBaseLabel: null,
          inlineProjectionReadOnly: null,
          inlineProjectionNotice: null,
          inlineCommitFailure: null,
          inlineEpochKey: null,
        }),

      resetLayoutState: () => {
        // Remove the persisted key from vscode state so the next reload starts fresh.
        // Calling set() immediately after re-persists the defaults, so the current
        // session also reflects the initial values.
        void useUiStore.persist.clearStorage();
        set({
          stepsCollapsed: initialState.stepsCollapsed,
          collapsedWorkflowListSections: [
            ...initialState.collapsedWorkflowListSections,
          ],
          outputCollapsed: initialState.outputCollapsed,
          editorCollapsed: initialState.editorCollapsed,
          settingsCollapsed: initialState.settingsCollapsed,
          lastDesktopSizes: { ...initialState.lastDesktopSizes },
          lastMobileSizes: { ...initialState.lastMobileSizes },
          mobileStepsOpen: initialState.mobileStepsOpen,
          mobileStepsMode: initialState.mobileStepsMode,
          terminalRailCollapsed: initialState.terminalRailCollapsed,
          terminalRailSizePx: initialState.terminalRailSizePx,
          diffsCollapsed: initialState.diffsCollapsed,
          undoDialogDiffsCollapsed: initialState.undoDialogDiffsCollapsed,
          runBannerPinned: initialState.runBannerPinned,
          stepHeaderPinned: initialState.stepHeaderPinned,
          workspaceEntrySort: { ...initialState.workspaceEntrySort },
        });
      },
    }),
    {
      name: "ctrlyoke-ui-state",
      // Rehydrated explicitly from main.tsx before App mounts so retained
      // panel reconnects do not call vscode.getState() during module import.
      skipHydration: true,
      storage: createJSONStorage(() => webviewRawStorage),
      // Only persist specific fields (layout preferences)
      partialize: (state) =>
        Object.fromEntries(
          persistedFields.map((key) => [key, state[key]])
        ) as Pick<UiState, (typeof persistedFields)[number]>,
    }
  )
);
