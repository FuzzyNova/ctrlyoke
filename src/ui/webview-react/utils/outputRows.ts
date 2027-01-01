import { pickOutputAttempt } from "@root/utils/OutputAttemptIdentity";
import { getEmptyStepLabel } from "@utils/stepLabels";
import type { WorkflowStep } from "@store/workflowStore";
import {
  CLI_EVENT_TYPES,
  EXECUTION_PHASES,
  FINAL_STEP_PHASES,
  OUTPUT_ACTIVITY_KINDS,
  getStreamingChunkKey,
  type ExecutionPhase,
} from "../types/messages";
import type {
  AskUserQuestionData,
  BackgroundWorkHoldData,
  BackgroundWorkAbandonedData,
  CliOutput as CliOutputType,
  CliEvent,
  McpToolCallData,
  OutputStatusMessage,
  ToolCall,
} from "../types/cliEvents";
import type {
  ParallelGroupDefinition,
  ScriptVerdict,
} from "@root/types/CtrlYokeTypes";
import { findParallelGroupForStep } from "./parallelGroups";
import { getBackgroundWorkAbandonedNotice } from "@root/utils/BackgroundWorkHoldText";
import {
  OUTPUT_FILTERED_RUN_REASONS,
  OUTPUT_ROW_KINDS,
  OUTPUT_MESSAGE_TYPES,
  OUTPUT_SUBAGENT_SCOPES,
  PARALLEL_GROUP_HEADER_LABELS,
  OPERATION_STATUS,
  STATUS_MESSAGE_SEVERITY,
  STEP_COLOR_MODES,
  STEP_STATUS,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  formatChildRunAttemptLabel,
  type HarnessId,
  type OutputFilteredRunReason,
  type OutputRowKind,
  type OutputSubagentScope,
  type ScriptOutputSource,
  type StepType,
} from "@root/types/DashboardConstants";
import { getStepType } from "@root/types/CtrlYokeTypes";
import type {
  StepOutput,
  UndoRecord,
  WorkspaceSnapshot,
  WorkflowOutputHistory,
  WorkflowRunMetadata,
} from "@root/types/OutputHistoryTypes";
import type {
  ChildRunRowData,
  HeadlessApprovalRequestMessage,
} from "@root/types/WebviewMessageTypes";
import {
  formatChildRunSelector,
  stepMatchesChildSegment,
} from "@root/utils/ChildRunSelector";
import { settlementChildKey } from "@root/utils/ChildRunIdentity";
import { buildChildRunRowDisplay } from "./subWorkflowDisplay";
import {
  childLatestKeyPrefix,
  selectChildLiveRows,
  selectChildSettledRows,
  withoutKeyPrefix,
} from "./childRunLatestRows";
import { isExecutionBusy } from "./status";
import { WebviewLog } from "@utils/logger";
import {
  normalizeTextForLayout,
  sanitizeTerminalOutput,
} from "@root/utils/TerminalOutputSanitizer";
import { getBackgroundTaskLabel } from "@root/utils/BackgroundWorkHoldText";
import {
  getScriptOutputText,
  getStepOutputText,
} from "@root/utils/StepOutputText";
import { StepOutputTextMode } from "@root/types/DashboardConstants";
import type { OutputMessage, OutputMessageTarget } from "./outputProjection";
import {
  getTargetKey,
  mapOrderedHistoryEntriesToMessages,
  outputMessageIdentityKey,
  sequenceOrigin,
} from "./outputProjection";
import { computePromptChangeSummary } from "./promptUndo";
import type { PromptChangeSummary } from "./promptUndo";
import {
  computeOutputDiffStats,
  getOutputDiffKey,
  getRawTextOutput,
  getToolCallBody,
  getVisibleStructuredEvents,
  isRenderableStructuredEvent,
  isScriptOutput,
} from "./outputRenderUtils";
import { buildUndoRecordKey } from "./undoRecordKey";
import {
  formatExecutionBadge,
  getStepAssistantTextForCopy,
} from "./outputUtils";
import { isAttemptKeyOfTarget } from "./outputAttemptKeys";
import type { DiffGapExpansionState } from "./outputRenderUtils";
import { getFileWriteContentBytes, getLayoutEvent } from "./runViewStubLayout";
import {
  DEFAULT_TOOL_CALL_EXPANSION_STATE,
  buildToolCallRenderPlan,
  estimateGenericToolCallHeight,
  type ToolCallRenderPlan,
  type ToolCallExpansionState,
} from "./toolCallLayout";
import {
  DEFAULT_COLLAPSED_COMMAND_MAX_CHARS,
  DEFAULT_COLLAPSED_OUTPUT_MAX_CHARS,
  DEFAULT_COLLAPSED_OUTPUT_MAX_LINES,
  SCRIPT_OUTPUT_LINES_PER_ROW,
  buildCollapsedSingleLinePreview,
  buildCollapsedOutputPreview,
  getCollapsedOutputMaxChars,
  getCollapsibleOutputChromeLineCount,
  stripTrailingNewline,
  splitTextIntoLineSegments,
  takeTrailingLines,
} from "./outputTruncation";
import { formatCliCommandDisplay } from "../../../utils/outputCommandDisplay";
import { resolveCtrlYokeToolView } from "../components/output/ctrlyoke-tools/registry";
import {
  OUTPUT_ROW_HORIZONTAL_PADDING,
  OUTPUT_SECTION_HEADER_NARROW_THRESHOLD,
  TOOL_CALL_BLOCK_HALF_VERTICAL_CHROME,
  TOOL_CALL_BLOCK_VERTICAL_CHROME,
  DEFAULT_OUTPUT_FONT_SIZE,
  estimateFileOperationHeaderLines,
  fileWriteActionLabelForBytes,
  outputChromeLineHeight,
  outputRowActivityChrome,
  outputRowGroupPadding,
  outputVisibilityButtonHeight,
  resolveOutputContentWidth,
  toolCallGutterWidth,
  toolCallLineHeight,
  toolResultLineHeight,
  toolResultPrefixWidth,
} from "./outputLineMetrics";
import type { DiffRenderPlan } from "./rdvAdapter";
import { resolveStepColor } from "./stepColor";
import {
  indexSubWorkflowRanWith,
  resolveEffectiveStepHarness,
} from "./subWorkflowDisplay";
import type { HarnessColorSettings } from "@root/types/CtrlYokeSettings";
import type { StepColorMode } from "@root/types/DashboardConstants";
import {
  formatFinalPassLabel,
  formatParallelStepsLabel,
  formatStepTargetLabel,
} from "@root/utils/FinalStepLabels";
import {
  assignSubagentOrdinals,
  indexSubagentSpawns,
  resolveSubagentLabel,
  spawnGroupKeys,
  subagentGroupKey,
} from "@root/utils/SubagentAttribution";
import type { SubagentAttribution } from "@root/types/CliOutputTypes";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { STRUCTURAL_CLI_EVENT_TYPES } from "@root/utils/HistoryEventKinds";
import {
  indexToolCallKinds,
  isSubagentSpawnRow,
  outputRowEventKind,
} from "./outputRowEventKind";
import { hiddenEventStubKey, outputEventKey } from "./hiddenEventKeys";
import { getStepCopyLabels } from "./outputCopyMenuLabels";

export interface OutputRowPromptUndoMeta {
  workspacePath: string;
  workspaceSnapshot?: WorkspaceSnapshot;
  undoRecord?: UndoRecord;
  allStepOutputs: CliOutputType[];
  summary: PromptChangeSummary;
}

export interface OutputRowDiffMeta {
  key: string;
  addedLines: number;
  removedLines: number;
  runs: Array<{
    count: number;
    addedLines: number;
    removedLines: number;
  }>;
  isCollapsed: boolean;
  expandedGaps?: DiffGapExpansionState;
  renderPlan: DiffRenderPlan;
}

export interface OutputRowToolCallMeta {
  expansion: ToolCallExpansionState;
  renderPlan: ToolCallRenderPlan;
  customViewHeight?: number;
}

export interface OutputRowBashExpansionState {
  commandExpanded: boolean;
  outputExpanded: boolean;
  errorExpanded: boolean;
}

/** `StepHiddenRowView`: `min-h-10`, or its button plus `py-2` and borders. */
function stepHiddenRowHeight(outputFontSize: number): number {
  return Math.max(40, outputVisibilityButtonHeight(outputFontSize) + 18);
}

/** The stub's key: its first hidden row's key, so it holds as the run grows. */
export function filteredRunRowKey(firstHiddenRowKey: string): string {
  return `${firstHiddenRowKey}${FILTERED_RUN_KEY_SUFFIX}`;
}

const FILTERED_RUN_KEY_SUFFIX = ":filtered";

/** The first hidden row's key a stub key was made from, if it is one. */
export function firstHiddenRowKeyOf(stubKey: string): string | undefined {
  return stubKey.endsWith(FILTERED_RUN_KEY_SUFFIX)
    ? stubKey.slice(0, -FILTERED_RUN_KEY_SUFFIX.length)
    : undefined;
}

/**
 * Below this width, in `em` of its own `text-xs` font, a `FilteredRunRowView`
 * with a subagent strip gives the strip its own line. The component's
 * `@max-[40em]` container query must use the same number.
 */
const FILTERED_RUN_STACK_WIDTH_EM = 40;

/** `gap-1` between the two lines of a stacked `FilteredRunRowView`. */
const FILTERED_RUN_STACK_GAP = 4;

/**
 * `FilteredRunRowView`: one line of text plus 12px, and a second line for the
 * subagent strip when it stacks.
 */
export function filteredRunRowHeight(
  row: Pick<FilteredRunRow, "depth" | "subagent">,
  outputFontSize: number,
  outputContentWidth?: number
): number {
  const width = resolveOutputContentWidth(
    outputContentWidth,
    OUTPUT_ROW_HORIZONTAL_PADDING + row.depth * SUBAGENT_ROW_INDENT_PX
  );
  const stacked =
    !!row.subagent &&
    width < FILTERED_RUN_STACK_WIDTH_EM * (outputFontSize - 1);
  return (
    outputChromeLineHeight(outputFontSize) +
    12 +
    (stacked
      ? outputVisibilityButtonHeight(outputFontSize) + FILTERED_RUN_STACK_GAP
      : 0)
  );
}

/** Lines of text in a typical `HeadlessApprovalCard`. */
const HEADLESS_APPROVAL_TEXT_LINES = 12;
/** The rest of that card: padding, borders and gaps. */
const HEADLESS_APPROVAL_VERTICAL_CHROME = 88;

function headlessApprovalRowHeight(outputFontSize: number): number {
  return (
    HEADLESS_APPROVAL_VERTICAL_CHROME +
    HEADLESS_APPROVAL_TEXT_LINES * outputChromeLineHeight(outputFontSize)
  );
}

export interface OutputRowBase<TRowKind extends OutputRowKind = OutputRowKind> {
  key: string;
  rowKind: TRowKind;
  target: OutputMessageTarget;
  estimateSize: number;
  /** The history attempt that produced this row, when the source names one. */
  runIndex?: number;
  attemptIndex?: number;
  groupStart?: boolean;
  groupEnd?: boolean;
  promptUndo?: OutputRowPromptUndoMeta;
  activityKey?: string;
  activityFirst?: boolean;
  activityLabel?: string;
  activityName?: string;
  /**
   * Step kind of the slice's step, so the activity label can draw the same
   * prompt/script glyph the steps panel and chip rail draw. Stamped alongside
   * `activityFirst` because only the labelled row renders it.
   */
  activityStepType?: StepType;
  /** Identity color painted by OutputRow's inset gutter bar. */
  stepColor?: string;
  sequence?: number;
  /** `sequence` is the webview's own, so the row has no durable identity. */
  localSequence?: boolean;
  undoReadOnlyReason?: string;
  /**
   * A row of a child run's latest output, shown under the child's summary in
   * the parent (`selectChildLatestRows`). Read-only: it offers no file undo,
   * which would act on the parent's step.
   */
  isChildLatestEvent?: boolean;
}

export interface StepAnchorRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.STEP_ANCHOR
> {
  target: OutputMessageTarget;
}

export interface HeadlessApprovalRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.HEADLESS_APPROVAL
> {
  target: OutputMessageTarget;
  approval: HeadlessApprovalRequestMessage;
  stepLabel: string;
  stepName?: string;
}

/** One member chip of a parallel group's output header. */
export interface ParallelGroupHeaderMember {
  stepIndex: number;
  /** `getTargetKey` form, so the chip writes `uiStore.outputFilters` directly. */
  targetKey: string;
  label: string;
  /** True when this member alone is visible — the chip's pressed state. */
  isSoloed: boolean;
}

/**
 * Opens a parallel group's section of the output stream: member counts and the
 * All/per-member filter chips.
 *
 * It is a row rather than a sibling of the scroll container because everything
 * else about it follows from that: it only exists once the group has produced
 * output (a group that has never run contributes no messages, so no header),
 * the pinned `RunSummaryBanner` scrolls over it like any other row instead of
 * covering it, and it sits with the output it describes rather than above
 * whichever run happens to be displayed.
 */
export interface ParallelGroupHeaderRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER
> {
  target: OutputMessageTarget;
  groupId: string;
  startIndex: number;
  endIndex: number;
  members: ParallelGroupHeaderMember[];
  running: number;
  complete: number;
  failed: number;
  /** True when no member is filtered out — the All chip's pressed state. */
  isAllVisible: boolean;
}

/**
 * A workflow step's header for one child attempt: the same one-line header a
 * prompt or script step gets, with the drill-in chevron and the attempt's
 * change viewer among its actions. Its summary follows in a
 * `SubWorkflowChildRow`.
 */
export interface SubWorkflowHeaderRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER
> {
  target: OutputMessageTarget;
  /** The host's projection of the attempt, path relative to the run on screen. */
  child: ChildRunRowData;
  /** The launching step's label (`Step 3`, `Final Step Pass 2`). */
  stepLabel: string;
  /** The step's name, else the child's. */
  stepName: string;
  /** More than one attempt of this step has a row, so each names its attempt. */
  showAttempt: boolean;
  attemptKey?: string;
  presentAttemptKeys?: readonly string[];
  /** See `CliHeaderRow.narrowLayout`. */
  narrowLayout?: boolean;
}

/**
 * One child attempt of a workflow step, summarized under its header where the
 * step's output belongs. It replaces the step's settlement status row, and
 * exists while the child runs too, which a settlement never could.
 */
export interface SubWorkflowChildRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD
> {
  target: OutputMessageTarget;
  /** The host's projection of the attempt, path relative to the run on screen. */
  child: ChildRunRowData;
}

/**
 * Between a child attempt's summary and its output: "Live output" above a
 * running child's window, "Latest output" above what a stopped child ended
 * with (`selectChildSettledRows`).
 */
export interface SubWorkflowLatestLabelRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL
> {
  target: OutputMessageTarget;
  label: string;
  childKey: string;
  /** The attempt, path relative to the run on screen. */
  child: ChildRunRowData["child"];
  childName: string;
  hidden: boolean;
}

/**
 * A running child's last few events (`selectChildLiveRows`) in a window of
 * fixed height, bottom-aligned and clipped at the top, with no scrollbar. Its
 * height never changes while the child runs, so its live updates never move
 * the rows around it.
 */
export interface SubWorkflowLiveWindowRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW
> {
  target: OutputMessageTarget;
  rows: OutputRenderRow[];
  /** The window's exact height; the estimate returns it unchanged. */
  heightPx: number;
}

export interface StepHiddenRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.STEP_HIDDEN
> {
  target: OutputMessageTarget;
  stepLabel: string;
  stepName?: string;
  /**
   * The attempt the row stands for. Absent only on the row of a hidden step
   * with no attempt yet.
   */
  attemptKey?: string;
  /** Set when the step has several attempts, so the row has to name its own. */
  attemptLabel?: string;
  /** All of the step's attempts, which showing one of them needs. */
  presentAttemptKeys?: readonly string[];
}

/**
 * One attempt of a step: a CLI attempt of any run and phase, or a workflow
 * step's child attempt.
 */
export interface OutputAttempt {
  /** What `hiddenAttemptKeys` and `anchorRowIndexByAttempt` are keyed by. */
  key: string;
  /** "Retry 1", "Re-run 1 · Initial Attempt", or a child's "Attempt 2". */
  label: string;
  /** Absent for a child attempt, which numbers itself (`childAttempt`). */
  runIndex?: number;
  attemptIndex?: number;
  /** 1-based. */
  childAttempt?: number;
  /** When the attempt last produced output. */
  latestTimestampMs: number;
}

/** The subagent a stub stands for, or whose rows it holds. */
export interface FilteredRunSubagent {
  groupKey: string;
  label: string;
  /** `assignSubagentOrdinals` ordinal within the step (`3`, `3.1`). */
  ordinal?: string;
}

/**
 * One line standing in for a contiguous run of rows the output filters hide
 * (Decision 5 of the output filter plan). Its key is its first hidden row's
 * key plus `:filtered`, so it holds while the run grows at its tail. Expanded,
 * it stays as the header of the rows it hid, which follow it with their usual
 * keys.
 *
 * With the `EVENT` reason it stands for one event the user hid by itself: its
 * key is `hiddenEventStubKey`, it always has `hiddenRows`, and it never expands
 * (showing the event removes the hide).
 */
export interface FilteredRunRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.FILTERED_RUN
> {
  target: OutputMessageTarget;
  reason: OutputFilteredRunReason;
  hiddenCount: number;
  /** Hidden rows per history kind; rows with no kind (spawn cards) are uncounted. */
  kindCounts: Partial<Record<HistoryEventKind, number>>;
  expanded: boolean;
  /** Diff rows represented by a collapsed stub, for the minimap. */
  hiddenDiffRows?: StructuredEventRow[];
  /**
   * The rows a collapsed stub hides, as references to the built rows (no
   * copies). History-search and subagent navigation read it to find the one
   * stub to expand. An expanded stub shows its rows, so it carries none.
   */
  hiddenRows?: OutputRenderRow[];
  /** The shallowest subagent depth among its rows; 0 for the main agent. */
  depth: number;
  /**
   * A subagent stub's hidden root, or the one subagent every row of a filter
   * stub belongs to.
   */
  subagent?: FilteredRunSubagent;
}

export interface FinalStepLabelRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.FINAL_STEP_LABEL
> {
  target: OutputMessageTarget;
  label: string;
}

export interface StatusRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.STATUS
> {
  target: OutputMessageTarget;
  status: OutputStatusMessage;
}

export interface CliHeaderRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.CLI_HEADER
> {
  target: OutputMessageTarget;
  output: CliOutputType;
  stepIndex: number;
  isFinalStep: boolean;
  stepLabel: string;
  stepName?: string;
  attemptIndex: number;
  runIndex: number;
  attemptKey?: string;
  presentAttemptKeys?: readonly string[];
  sequence?: number;
  promptUndo?: OutputRowPromptUndoMeta;
  /**
   * The pane is in the output section header's narrow tier: the header drops
   * its timestamp and harness/model label and uses the compact change label.
   * The title's tooltip keeps all of it.
   */
  narrowLayout?: boolean;
}

export interface PromptRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.PROMPT
> {
  target: OutputMessageTarget;
  text: string;
  /** Sits directly under its step header (tightens the gap between them). */
  followsHeader?: boolean;
}

interface CommandRowBase<
  TRowKind extends OutputRowKind,
> extends OutputRowBase<TRowKind> {
  target: OutputMessageTarget;
  /** Sits directly under its step header (no prompt row in between). */
  followsHeader?: boolean;
  workingDirectory?: string;
  command: string;
  sentToRunningTerminal?: boolean;
}

export interface CliCommandRow extends CommandRowBase<
  typeof OUTPUT_ROW_KINDS.CLI_COMMAND
> {}

export interface ScriptCommandRow extends CommandRowBase<
  typeof OUTPUT_ROW_KINDS.SCRIPT_COMMAND
> {
  /** Picks the row's history kind (script, pre- or end-condition). */
  scriptSource?: ScriptOutputSource;
}

export interface ErrorRow extends OutputRowBase<typeof OUTPUT_ROW_KINDS.ERROR> {
  target: OutputMessageTarget;
  timestamp?: string;
  errorMessage: string;
}

export interface StructuredEventRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.STRUCTURED_EVENT
> {
  target: OutputMessageTarget;
  event: CliEvent;
  subagent?: {
    depth: number;
    label: string;
    groupKey: string;
    /** `assignSubagentOrdinals` ordinal within the step (`3`, `3.1`). */
    ordinal?: string;
    showLabel: boolean;
  };
  /**
   * On a spawn card: the subagent groups it launched (one per child), so its
   * Hide toggle names exactly the keys the child rows carry.
   */
  spawnGroups?: ReadonlyArray<{ groupKey: string; label: string }>;
  eventIndex: number;
  sequence?: number;
  rawTextOutput: boolean;
  workspaceSnapshot?: WorkspaceSnapshot;
  undoRecord?: UndoRecord;
  /**
   * The diff collapse/expansion state key for a file-operation event, whether
   * or not the event currently draws a diff. Set so a row rebuilt from a
   * fetched body (`fillStructuredEventRowBody`) resolves the same state as the
   * full build without re-deriving the slice/attempt identity.
   */
  diffKeyBase?: string;
  diff?: OutputRowDiffMeta;
  toolCall?: OutputRowToolCallMeta;
  /** Whether dense tool-call header toggles have room for their text label. */
  showParamsLabel?: boolean;
  bashExpansion?: OutputRowBashExpansionState;
  collapsedToolOutputLineCount?: number;
  /** Width-aware character budget backing the collapsed Bash preview. */
  collapsedToolOutputMaxCharacters?: number;
  hideDiff: boolean;
}

export interface PlainResponseRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.PLAIN_RESPONSE
> {
  target: OutputMessageTarget;
  text: string;
  rawTextOutput: boolean;
  animated: boolean;
  /** When the message this text belongs to started; feeds the hover tooltip. */
  timestampMs?: number;
}

/**
 * One slice of a script's stdout/stderr.
 *
 * Script output is plain text with no structured events, so it used to render
 * as a single `plain-response` row holding the entire accumulated output. That
 * row is indivisible: the virtualizer cannot page it, every append re-lays-out
 * every character already on screen, and a chatty `npm test` reached hundreds
 * of KB — enough to wedge the pane in a measure/render loop for minutes after
 * the process had already exited. Slicing it into bounded rows makes each
 * append touch one row's DOM and lets virtualization do its job.
 */
export interface ScriptOutputRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.SCRIPT_OUTPUT
> {
  target: OutputMessageTarget;
  text: string;
  /** The whole output this is a slice of, withheld lines included. */
  fullText: string;
  /** Picks the row's history kind (script, pre- or end-condition). */
  scriptSource?: ScriptOutputSource;
  /** Position within the emitted slices; only the ends carry block padding. */
  isFirstSegment: boolean;
  isLastSegment: boolean;
  /**
   * Present on the last emitted slice when output is being withheld, or when
   * the user expanded it and can collapse again. Keyed separately from the row
   * because which row carries the toggle changes with the expansion state.
   */
  tailToggle?: {
    key: string;
    hiddenLineCount: number;
    expanded: boolean;
  };
  /**
   * On the first slice of a child's script output the host cut to its tail
   * (`ChildRunLatestOutput.cutScriptOutput`), when that slice starts with
   * the earliest line kept: a line above it says the output was cut.
   */
  outputCut?: boolean;
}

export interface StatsRow extends OutputRowBase<typeof OUTPUT_ROW_KINDS.STATS> {
  target: OutputMessageTarget;
  output: CliOutputType;
  outputText?: string;
}

export interface ScriptVerdictRow extends OutputRowBase<
  typeof OUTPUT_ROW_KINDS.SCRIPT_VERDICT
> {
  target: OutputMessageTarget;
  verdict: ScriptVerdict;
  expanded: boolean;
  /** Picks the row's history kind (script, pre- or end-condition). */
  scriptSource?: ScriptOutputSource;
}

export type OutputRenderRow =
  | StepAnchorRow
  | HeadlessApprovalRow
  | ParallelGroupHeaderRow
  | SubWorkflowHeaderRow
  | SubWorkflowChildRow
  | SubWorkflowLatestLabelRow
  | SubWorkflowLiveWindowRow
  | StepHiddenRow
  | FilteredRunRow
  | FinalStepLabelRow
  | StatusRow
  | CliHeaderRow
  | PromptRow
  | CliCommandRow
  | ScriptCommandRow
  | ErrorRow
  | StructuredEventRow
  | PlainResponseRow
  | ScriptOutputRow
  | ScriptVerdictRow
  | StatsRow;

export interface BuildOutputRowsInput {
  allMessages: readonly OutputMessage[];
  /** Child attempt rows of the run on screen, from the host. */
  childRunRows?: readonly ChildRunRowData[];
  steps: readonly WorkflowStep[];
  finalStep: WorkflowStep | null | undefined;
  parallelGroups?: readonly ParallelGroupDefinition[];
  /**
   * Steps the extension currently reports as executing. A step can be active
   * before its `status` lands, so the parallel-group header counts a member as
   * running when either signal says so.
   */
  activeStepIndices?: readonly number[];
  /** Current pending headless tool approvals for the displayed workflow. */
  pendingHeadlessApprovals?: readonly HeadlessApprovalRequestMessage[];
  /** Workflow-level fallback for prompt-step harness resolution. */
  effectiveHarness?: HarnessId;
  /** Dashboard-only per-harness identity color settings. */
  stepColorMode?: StepColorMode;
  harnessColorSettings?: HarnessColorSettings;
  streamingChunks: Record<string, string>;
  finalStepStreamingChunks: Record<string, string>;
  isExecutionActive: boolean;
  /**
   * Whether step headers carry a change summary ("View N files"). True mid-run
   * too, including for the step still streaming: the dialog it opens is where
   * undo is refused while a step is in flight.
   */
  showChangeActions: boolean;
  isViewingHistory: boolean;
  historyOutputs: {
    orderedEntries: WorkflowOutputHistory["orderedEntries"];
    promptOutputs: Record<number, StepOutput>;
    finalStepOutputs?: Record<number, StepOutput>;
    runMetadata: WorkflowRunMetadata;
  } | null;
  workspaceSnapshots: Record<number, WorkspaceSnapshot | undefined>;
  finalStepWorkspaceSnapshots: Record<number, WorkspaceSnapshot | undefined>;
  undoRecords: Record<string, UndoRecord | undefined>;
  diffCollapseState: ReadonlyMap<string, boolean>;
  diffExpansionState: ReadonlyMap<string, DiffGapExpansionState>;
  toolCallExpansionState: ReadonlyMap<string, ToolCallExpansionState>;
  bashExpansionState?: ReadonlyMap<string, OutputRowBashExpansionState>;
  scriptVerdictExpansionState?: ReadonlyMap<string, boolean>;
  /** Keyed by `ScriptOutputRow.tailToggle.key`, not by row key. */
  scriptOutputExpansionState?: ReadonlyMap<string, boolean>;
  /**
   * Steps whose content is replaced by StepHiddenRows, one for each attempt
   * (a single one for a step with at most one).
   */
  hiddenTargetKeys?: ReadonlySet<string>;
  /** Attempts (`OutputAttempt.key`) replaced by their own StepHiddenRow. */
  hiddenAttemptKeys?: ReadonlySet<string>;
  hiddenChildOutputKeys?: ReadonlySet<string>;
  /**
   * The output filters (`ui.outputHiddenEventKinds` and the view address's
   * `OutputFilterEntry`). Absent means unfiltered. Hidden content rows
   * collapse into `FilteredRunRow` stubs; a child run's latest-output rows
   * are never filtered by these.
   */
  hiddenEventKinds?: ReadonlySet<HistoryEventKind>;
  subagentScope?: OutputSubagentScope;
  /** `subagentGroupKey`s; hiding one hides its descendants too. */
  hiddenSubagentKeys?: ReadonlySet<string>;
  /** `outputEventKey`s of events the user hid one at a time. */
  hiddenEventKeys?: ReadonlySet<string>;
  /** `FilteredRunRow` keys whose hidden rows are shown under the stub. */
  expandedHiddenRunKeys?: ReadonlySet<string>;
  defaultDiffCollapsed: boolean;
  diffViewType?: "split" | "unified";
  outputFontSize?: number;
  outputContentWidth?: number;
  /** Approximate number of wrapped result lines shown before Bash and generic tool output collapses. */
  collapsedToolOutputLineCount?: number;
  /** `ui.wordWrap`; diff row heights are baked in at build time, so it lives here. */
  wordWrap?: boolean;
  /**
   * A child run's attempts (`outputMessageIdentityKey`) whose script output
   * the host cut to its tail; only the build of a child's output sets it.
   */
  cutScriptOutputKeys?: ReadonlyMap<
    string,
    { stdout: boolean; stderr: boolean }
  >;
}

export function getParallelGroupForStep(
  parallelGroups: readonly ParallelGroupDefinition[] | undefined,
  stepIndex: number
): ParallelGroupDefinition | undefined {
  const group = findParallelGroupForStep(parallelGroups, stepIndex);
  return group && group.startIndex !== group.endIndex ? group : undefined;
}

type StepOutputArtifactsInput = Pick<
  BuildOutputRowsInput,
  | "isViewingHistory"
  | "historyOutputs"
  | "workspaceSnapshots"
  | "finalStepWorkspaceSnapshots"
  | "undoRecords"
>;

type ConcurrentGroupInput = Pick<BuildOutputRowsInput, "parallelGroups"> &
  StepOutputArtifactsInput;

export function getConcurrentGroupArtifactsForStep(
  input: ConcurrentGroupInput,
  stepIndex: number
):
  | {
      group: ParallelGroupDefinition;
      groupSnapshot: WorkspaceSnapshot;
    }
  | undefined {
  const group = getParallelGroupForStep(input.parallelGroups, stepIndex);
  if (!group) return undefined;
  const { workspaceSnapshot: groupSnapshot } = getStepOutputArtifacts(input, {
    kind: FINAL_STEP_PHASES.QUEUE,
    index: group.startIndex,
  });
  if (groupSnapshot?.parallelGroupId !== group.id) return undefined;
  return { group, groupSnapshot };
}

export function getConcurrentGroupForStep(
  input: ConcurrentGroupInput,
  stepIndex: number
): ParallelGroupDefinition | undefined {
  return getConcurrentGroupArtifactsForStep(input, stepIndex)?.group;
}

/**
 * Identity of one attempt's row block: `<target>:run<n>:attempt<n>`, plus
 * `:<phase>` for a condition script. A step's pre-condition and its prompt
 * share run and attempt indices, so without the phase they claimed one
 * block: the prompt's first activity slice found the block's leading chrome
 * already emitted (no header, prompt or command row), and the pre-condition
 * was not the block's last slice (no verdict row).
 */
export function getAttemptRowKeyBase(
  targetKey: string,
  runIndex: number,
  attemptIndex: number,
  phase: ExecutionPhase | undefined
): string {
  const base = `${targetKey}:run${runIndex}:attempt${attemptIndex}`;
  return phase && phase !== EXECUTION_PHASES.PROMPT ? `${base}:${phase}` : base;
}

/**
 * Row-key namespace for the rows a single message contributes.
 *
 * **Every row key must be unique across the whole list.** The virtualizer keys
 * its measurement cache by `row.key` (`getItemKey`) and React keys the DOM by
 * it, so two rows sharing a key each adopt the other's measured height: the
 * pane renders large gaps, jumps while scrolling, and the measure -> setState
 * -> re-measure cycle can fail to converge until React throws #185 ("Maximum
 * update depth exceeded") and takes the whole dashboard down.
 *
 * The attempt identity alone stopped being unique once the chronological
 * activity projection landed. It slices one attempt into many messages, and
 * each slice's `activityEvents` is its own array whose `originalIndex` restarts
 * at 0 — so every slice of an attempt produced the same `:header`, `:event:0`
 * and `:stats` keys. Slices are therefore namespaced by their `activityKey`,
 * which `mapOrderedHistoryEntriesToMessages` already assigns uniquely.
 */
function getRowKeyBase(
  attemptRowKeyBase: string,
  message: OutputMessage
): string {
  return message.isActivity && message.activityKey
    ? `${attemptRowKeyBase}:activity:${message.activityKey}`
    : attemptRowKeyBase;
}

function mayBeScriptOutput(
  input: BuildOutputRowsInput,
  message: OutputMessage
): boolean {
  if (!message.isActivity || message.aggregate) return false;
  if ((message.phase ?? EXECUTION_PHASES.PROMPT) !== EXECUTION_PHASES.PROMPT) {
    return true;
  }
  const { workflowStep } = getStepTargetIdentity(input, message.target);
  return getStepKind(workflowStep) === STEP_TYPES.SCRIPT;
}

export interface BuildOutputRowsResult {
  presentChildOutputKeys: ReadonlySet<string>;
  rows: OutputRenderRow[];
  uniqueStepTargets: OutputMessageTarget[];
  stepOutputsMap: Map<string, CliOutputType[]>;
  lastCliIndexPerStep: Map<string, number>;
  firstRowIndexByTarget: Map<string, number>;
  anchorRowIndexByTarget: Map<string, number>;
  anchorRowIndexByAttempt: Map<string, number>;
  /**
   * Every attempt of each step (by target key), hidden or not, in output
   * order.
   */
  attemptsByTarget: ReadonlyMap<string, readonly OutputAttempt[]>;
  /**
   * The attempt a message belongs to, a workflow step's child attempts
   * included; undefined when it names none.
   */
  attemptKeyOf: AttemptKeyResolver;
  /**
   * Content rows built (events, responses, prompts, commands, script output,
   * statuses and errors; not stubs, framing rows or a child's latest output),
   * and how many of them render. Rows of a hidden step or attempt are never built.
   */
  contentRowCount: number;
  visibleContentRowCount: number;
}

/** A step's trimmed authored name, or `fallback` when it has none. */
export function getStepName(
  step: WorkflowStep | null | undefined,
  fallback: string
): string {
  const name = step?.name?.trim();
  return name || (step && getEmptyStepLabel(step)) || fallback;
}

/**
 * Normalize a step to its kind. Prompt steps historically omit `type`, so
 * anything that is not explicitly a script step is a prompt step — the same
 * classification used by the core `isScriptStep` guard.
 */
function getStepKind(step: WorkflowStep | null | undefined): StepType {
  return step ? getStepType(step) : STEP_TYPES.PROMPT;
}

/** How an output target names itself: its step, label and authored name. */
interface StepTargetIdentity {
  workflowStep: WorkflowStep | null | undefined;
  stepLabel: string;
  stepName: string | undefined;
}

function getStepTargetIdentity(
  input: BuildOutputRowsInput,
  target: OutputMessageTarget
): StepTargetIdentity {
  const isFinalStep = target.kind === FINAL_STEP_PHASES.FINAL_STEP;
  const workflowStep = isFinalStep
    ? input.finalStep
    : input.steps[target.index];
  return {
    workflowStep,
    stepLabel: formatStepTargetLabel(isFinalStep, target.index),
    stepName: isFinalStep
      ? getStepName(workflowStep, formatFinalPassLabel(target.index + 1))
      : workflowStep?.name?.trim() || undefined,
  };
}

/**
 * The `⚡ Step N` attribution stamped on the row that opens an activity slice.
 * Shared by the CLI and status paths so a final-step pass is labelled as a pass
 * on both.
 */
function getActivityAttribution(
  identity: StepTargetIdentity
): Pick<
  OutputRowBase,
  "activityFirst" | "activityLabel" | "activityName" | "activityStepType"
> {
  return {
    activityFirst: true,
    activityLabel: identity.stepLabel,
    activityName: identity.stepName,
    activityStepType: getStepKind(identity.workflowStep),
  };
}

export function getStepOutputArtifacts(
  input: StepOutputArtifactsInput,
  target: OutputMessageTarget
): {
  workspaceSnapshot?: WorkspaceSnapshot;
  undoRecord?: UndoRecord;
} {
  if (input.isViewingHistory && input.historyOutputs) {
    const stepOutput =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? input.historyOutputs.promptOutputs[target.index]
        : input.historyOutputs.finalStepOutputs?.[target.index];
    return {
      workspaceSnapshot: stepOutput?.workspaceSnapshot,
      undoRecord: stepOutput?.undoRecord,
    };
  }

  return {
    workspaceSnapshot:
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? input.workspaceSnapshots[target.index]
        : input.finalStepWorkspaceSnapshots[target.index],
    undoRecord: input.undoRecords[buildUndoRecordKey(target)],
  };
}

function getStreamingChunk(
  input: BuildOutputRowsInput,
  target: OutputMessageTarget,
  phase?: ExecutionPhase,
  runIndex = 0,
  attemptIndex = 0
): string {
  return target.kind === FINAL_STEP_PHASES.QUEUE
    ? input.streamingChunks[
        getStreamingChunkKey(
          target.index,
          phase,
          runIndex,
          attemptIndex,
          OUTPUT_ACTIVITY_KINDS.TEXT,
          FINAL_STEP_PHASES.QUEUE
        )
      ] || ""
    : input.finalStepStreamingChunks[
        getStreamingChunkKey(
          target.index,
          phase,
          runIndex,
          attemptIndex,
          OUTPUT_ACTIVITY_KINDS.TEXT,
          FINAL_STEP_PHASES.FINAL_STEP
        )
      ] || "";
}

/**
 * Calibrated horizontal allowance for *prose* rows (markdown, plain responses,
 * thinking, status). It is deliberately much larger than the row's real
 * padding: it also absorbs markdown's own block indents and the
 * proportional-glyph error left over from estimating rendered text by character
 * count. Rows inside a ● block have exact geometry instead — use
 * OUTPUT_ROW_HORIZONTAL_PADDING there, not this.
 */
const OUTPUT_ROW_HORIZONTAL_CHROME = 72;
const STATS_HORIZONTAL_CHROME = 96;
const OUTPUT_BLOCK_VERTICAL_CHROME = 32;
const THINKING_LABEL_HEIGHT = 18;
/** Left margin per nesting level of a subagent row; `OutputRow` renders it. */
export const SUBAGENT_ROW_INDENT_PX = 12;
/** `pl-3` padding plus the 1px left border of a subagent row. */
const SUBAGENT_ROW_HORIZONTAL_CHROME = 12;
const THINKING_CONTENT_VERTICAL_CHROME = 14;
const THINKING_OUTER_VERTICAL_CHROME = 6;
const STATUS_ROW_VERTICAL_CHROME = 20;
const HEADER_VERTICAL_CHROME = 14; // py-spacing-xs(8) + mb-spacing-sm(6)
const STATS_VERTICAL_CHROME = 10;
const BASH_RESULT_MAX_CHARS = DEFAULT_COLLAPSED_OUTPUT_MAX_CHARS;

function resolveContentWidth(
  outputContentWidth?: number,
  chrome = OUTPUT_ROW_HORIZONTAL_CHROME
): number {
  return resolveOutputContentWidth(outputContentWidth, chrome);
}

/**
 * Counting wrapped lines is O(text length) — two full-string regex passes plus
 * a split — and `estimateOutputRowHeight` is called several times per render
 * for the same row (the virtualizer's `estimateSize`, the `rowLayout` model,
 * and measurement reconciliation). That repetition is free for ordinary rows
 * but dominates when a row holds a streaming script's entire output, which is
 * a single unbounded row that can reach hundreds of KB.
 *
 * Cache only large texts: small rows are cheap to recount and would evict the
 * one entry that matters. Keyed on the text itself — repeated lookups with the
 * same string reference are cheap once V8 has cached its hash — with the layout
 * parameters stored alongside and revalidated, since they change far less often
 * than the text does.
 */
const WRAPPED_LINE_COUNT_CACHE_MIN_CHARS = 4096;
const WRAPPED_LINE_COUNT_CACHE_MAX_ENTRIES = 16;

interface WrappedLineCountCacheEntry {
  charsPerLine: number;
  emptyLineWeight: number;
  wrapAtWords: boolean;
  count: number;
}

const wrappedLineCountCache = new Map<string, WrappedLineCountCacheEntry>();

function countWrappedLines(
  text: string,
  charsPerLine: number,
  emptyLineWeight: number,
  wrapAtWords: boolean
): number {
  return normalizeTextForLayout(text)
    .split("\n")
    .reduce((total, rawLine) => {
      if (rawLine.length === 0) {
        return total + emptyLineWeight;
      }
      if (wrapAtWords) {
        return total + countPreWrappedLineSegments(rawLine, charsPerLine);
      }
      return total + Math.max(1, Math.ceil(rawLine.length / charsPerLine));
    }, 0);
}

/**
 * Approximate `white-space: pre-wrap` plus `overflow-wrap: anywhere`.
 *
 * The browser prefers a whitespace break before falling back to an arbitrary
 * character break. Treating every prose line as perfectly packed therefore
 * under-counts narrow prompt and CLI-command rows by roughly 20%: unused space
 * at each word boundary accumulates over dozens of visual lines.
 */
function countPreWrappedLineSegments(
  rawLine: string,
  charsPerLine: number
): number {
  const words = rawLine.trim().split(/\s+/);
  if (words.length === 0 || (words.length === 1 && words[0] === "")) {
    return 1;
  }

  let lines = 1;
  let usedColumns = 0;
  for (const word of words) {
    if (word.length <= charsPerLine) {
      const separatorColumns = usedColumns === 0 ? 0 : 1;
      if (usedColumns + separatorColumns + word.length <= charsPerLine) {
        usedColumns += separatorColumns + word.length;
      } else {
        lines += 1;
        usedColumns = word.length;
      }
      continue;
    }

    let remainingWordColumns = word.length;
    if (usedColumns > 0) {
      const availableColumns = Math.max(0, charsPerLine - usedColumns - 1);
      remainingWordColumns -= availableColumns;
      lines += 1;
    }
    lines += Math.floor((remainingWordColumns - 1) / charsPerLine);
    usedColumns = ((remainingWordColumns - 1) % charsPerLine) + 1;
  }
  return lines;
}

function estimateWrappedLineCount(
  text: string,
  outputContentWidth: number | undefined,
  outputFontSize: number,
  options?: {
    chrome?: number;
    charWidthMultiplier?: number;
    // How much vertical weight to give empty lines (paragraph separators).
    // Default 1.0 counts them as full lines. Use 0.5 for markdown where \n\n
    // renders as a compact paragraph margin rather than a blank line.
    emptyLineWeight?: number;
    wrapAtWords?: boolean;
  }
): number {
  if (text.length === 0) {
    return 0;
  }

  const availableWidth = resolveContentWidth(
    outputContentWidth,
    options?.chrome ?? OUTPUT_ROW_HORIZONTAL_CHROME
  );
  const charWidth = Math.max(
    5.5,
    outputFontSize * (options?.charWidthMultiplier ?? 0.62)
  );
  const charsPerLine = Math.max(8, Math.floor(availableWidth / charWidth));
  const emptyLineWeight = options?.emptyLineWeight ?? 1.0;
  const wrapAtWords = options?.wrapAtWords ?? false;

  if (text.length < WRAPPED_LINE_COUNT_CACHE_MIN_CHARS) {
    return countWrappedLines(text, charsPerLine, emptyLineWeight, wrapAtWords);
  }

  const cached = wrappedLineCountCache.get(text);
  if (
    cached &&
    cached.charsPerLine === charsPerLine &&
    cached.emptyLineWeight === emptyLineWeight &&
    cached.wrapAtWords === wrapAtWords
  ) {
    return cached.count;
  }

  const count = countWrappedLines(
    text,
    charsPerLine,
    emptyLineWeight,
    wrapAtWords
  );
  // Map preserves insertion order, so the first key is the oldest entry.
  if (
    !cached &&
    wrappedLineCountCache.size >= WRAPPED_LINE_COUNT_CACHE_MAX_ENTRIES
  ) {
    const oldest = wrappedLineCountCache.keys().next();
    if (!oldest.done) {
      wrappedLineCountCache.delete(oldest.value);
    }
  }
  wrappedLineCountCache.set(text, {
    charsPerLine,
    emptyLineWeight,
    wrapAtWords,
    count,
  });
  return count;
}

function estimateTextBlockHeight(
  text: string,
  outputContentWidth: number | undefined,
  outputFontSize: number,
  options?: {
    chrome?: number;
    verticalChrome?: number;
    charWidthMultiplier?: number;
    lineHeightMultiplier?: number;
    emptyLineWeight?: number;
    wrapAtWords?: boolean;
  }
): number {
  const lineCount = estimateWrappedLineCount(
    text,
    outputContentWidth,
    outputFontSize,
    {
      chrome: options?.chrome,
      charWidthMultiplier: options?.charWidthMultiplier,
      emptyLineWeight: options?.emptyLineWeight,
      wrapAtWords: options?.wrapAtWords,
    }
  );
  if (lineCount === 0) {
    return 0;
  }

  const lineHeight = Math.max(
    16,
    outputFontSize * (options?.lineHeightMultiplier ?? 1.55)
  );
  return (
    lineCount * lineHeight +
    (options?.verticalChrome ?? OUTPUT_BLOCK_VERTICAL_CHROME)
  );
}

// ── Markdown table layout (streamdown's renderer) ──────────────────────────
// Streamdown wraps every table in a bordered card with a control bar (copy /
// download / fullscreen buttons) and an overflow-x-auto scroll region:
//   <div class="my-4 ... rounded-lg border p-2">      ← wrapper
//     <div class="...justify-end gap-1">...buttons</div> ← control bar
//     <div class="overflow-x-auto ... border rounded-sm"> ← scroll region
//       <table class="w-full divide-y">                ← th: nowrap px-4 py-2
// Cells use px-4 (32px horizontal) / py-2 (16px vertical) padding, header cells
// are whitespace-nowrap (always one line), body cells wrap.
const TABLE_CELL_HPAD = 32; // px-4 left + right
const TABLE_CELL_VCHROME = 17; // py-2 (16) + divide-y border (1)
// my-4 (32) + p-2 (16) + gap-2 (8) + control bar (~26) + inner/outer borders (4)
const TABLE_WRAPPER_VCHROME = 86;
const TABLE_WRAPPER_HCHROME = 20; // p-2 (16) + inner + outer borders (4)
// When a many-column table overflows the pane, the browser crams columns far
// below their natural width. Empirically (10-col real-world table measured at
// 3747px) columns settle around ~7-8 characters wide; 7.5 lands the estimate at
// ~3900px (+4%, intentionally a touch high — under-estimates cause scroll jumps).
const TABLE_OVERFLOW_COL_CHARS = 7.5;

// Mermaid fenced blocks auto-render to a diagram (see MermaidBlock) whose height
// can't be derived from the source text. Use a flat per-diagram estimate (header
// bar + a typical diagram); the virtualizer corrects to the real measured height
// once the row is realized.
const MERMAID_DIAGRAM_ESTIMATED_HEIGHT = 280;

function isTableRowLine(line: string): boolean {
  return line.trim().startsWith("|");
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    /^\|?[\s:|-]+\|?$/.test(trimmed) &&
    trimmed.includes("-") &&
    trimmed.includes("|")
  );
}

function parseTableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/**
 * Estimates the rendered height of a single streamdown markdown table. Models
 * CSS auto table-layout: columns size between their min-content (longest word)
 * and max-content (longest cell) width, clamped to the available pane width;
 * when the table overflows, columns are capped narrow and body cells wrap. Row
 * height is driven by the tallest cell in each row.
 */
function estimateMarkdownTableHeight(
  blockLines: string[],
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  const rows = blockLines.filter(isTableRowLine);
  if (rows.length < 1) {
    return 0;
  }
  const header = parseTableCells(rows[0]);
  const body = rows
    .slice(1)
    .filter((line) => !isTableSeparatorLine(line))
    .map(parseTableCells);
  const columnCount = Math.max(
    header.length,
    ...body.map((cells) => cells.length),
    1
  );

  const charWidth = Math.max(5.5, outputFontSize * 0.6);
  const lineHeight = Math.max(16, outputFontSize * 1.5);
  const availableWidth =
    resolveContentWidth(outputContentWidth, OUTPUT_ROW_HORIZONTAL_CHROME) -
    TABLE_WRAPPER_HCHROME;
  const overflowColWidth =
    TABLE_CELL_HPAD + TABLE_OVERFLOW_COL_CHARS * charWidth;

  // Per-column min-content (longest unbreakable word; header is nowrap so its
  // whole text counts) and max-content (longest cell) widths, in pixels.
  const minWidths: number[] = [];
  const maxWidths: number[] = [];
  for (let c = 0; c < columnCount; c++) {
    const headerText = header[c] ?? "";
    let longestWord = headerText.length;
    let longestCell = headerText.length;
    for (const cells of body) {
      const cell = cells[c] ?? "";
      longestCell = Math.max(longestCell, cell.length);
      for (const word of cell.split(/\s+/)) {
        longestWord = Math.max(longestWord, word.length);
      }
    }
    minWidths.push(longestWord * charWidth + TABLE_CELL_HPAD);
    maxWidths.push(longestCell * charWidth + TABLE_CELL_HPAD);
  }
  const sumMin = minWidths.reduce((a, b) => a + b, 0);
  const sumMax = maxWidths.reduce((a, b) => a + b, 0);

  let columnWidths: number[];
  if (sumMax <= availableWidth) {
    // Table fits at full width — every cell renders on a single line.
    columnWidths = maxWidths;
  } else if (sumMin >= availableWidth) {
    // Table overflows even at min-content — columns are crammed/capped narrow.
    columnWidths = minWidths.map((w) => Math.min(w, overflowColWidth));
  } else {
    // Distribute the slack between min and max proportionally (CSS auto layout).
    const slack = availableWidth - sumMin;
    const span = sumMax - sumMin || 1;
    columnWidths = minWidths.map(
      (w, i) => w + (slack * (maxWidths[i] - w)) / span
    );
  }
  const charsPerColumn = columnWidths.map((w) =>
    Math.max(1, Math.floor((w - TABLE_CELL_HPAD) / charWidth))
  );

  // Header is nowrap → exactly one line. Each body row is as tall as its
  // tallest (most-wrapped) cell.
  let height = lineHeight + TABLE_CELL_VCHROME;
  for (const cells of body) {
    let rowLines = 1;
    for (let c = 0; c < columnCount; c++) {
      const cellLength = (cells[c] ?? "").length;
      rowLines = Math.max(rowLines, Math.ceil(cellLength / charsPerColumn[c]));
    }
    height += rowLines * lineHeight + TABLE_CELL_VCHROME;
  }
  return height + TABLE_WRAPPER_VCHROME;
}

function estimateMarkdownBlockHeight(
  text: string,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  // Split the text into prose and table blocks. Tables render through
  // streamdown's bordered table card with its own column-wrapping behavior, so
  // they need a dedicated estimator — wrapping them as plain full-width text
  // (as the base estimate does) under-counts the height of narrow columns by 3×.
  const lines = normalizeTextForLayout(text).split("\n");
  const proseLines: string[] = [];
  const tableBlocks: string[][] = [];
  let mermaidBlocks = 0;
  let i = 0;
  while (i < lines.length) {
    // Mermaid fenced block — auto-renders to a diagram, not source text, so
    // pull it out of the prose estimate and count it for a flat diagram height.
    if (/^```mermaid\b/.test(lines[i].trim())) {
      mermaidBlocks++;
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        i++;
      }
      if (i < lines.length) {
        i++; // consume the closing fence
      }
      continue;
    }
    // A GFM table is a header row immediately followed by a separator row.
    if (
      isTableRowLine(lines[i]) &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const block = [lines[i], lines[i + 1]];
      i += 2;
      while (i < lines.length && isTableRowLine(lines[i])) {
        block.push(lines[i]);
        i++;
      }
      tableBlocks.push(block);
      continue;
    }
    proseLines.push(lines[i]);
    i++;
  }
  const proseText = proseLines.join("\n");

  // emptyLineWeight: 0.5 — \n\n paragraph breaks render as compact margins
  // (~half a line height), not as full blank lines. Without this, long AI
  // responses with many paragraph breaks are consistently over-estimated by
  // 10-15%, which the bucket correction can't fix (it only scales upward).
  const baseHeight = estimateTextBlockHeight(
    proseText,
    outputContentWidth,
    outputFontSize,
    {
      // 0.47: calibrated from scaleFactor data — 0.42 underestimated (1.12×),
      // 0.56 overestimated (0.78×). Linear interpolation targets scaleFactor=1.0.
      charWidthMultiplier: 0.47,
      lineHeightMultiplier: 1.6,
      verticalChrome: 28,
      emptyLineWeight: 0.5,
    }
  );
  const headingCount = (proseText.match(/^#{1,6}\s+/gm) ?? []).length;
  const bulletCount = (proseText.match(/^\s*(?:[-*+]|\d+\.)\s+/gm) ?? [])
    .length;
  const codeFenceCount = Math.floor(
    (proseText.match(/^```/gm) ?? []).length / 2
  );
  const blockQuoteCount = (proseText.match(/^\s*>\s+/gm) ?? []).length;

  const tableHeight = tableBlocks.reduce(
    (total, block) =>
      total +
      estimateMarkdownTableHeight(block, outputContentWidth, outputFontSize),
    0
  );

  return (
    baseHeight +
    headingCount * 8 +
    bulletCount * 2 +
    codeFenceCount * 14 +
    blockQuoteCount * 6 +
    tableHeight +
    mermaidBlocks * MERMAID_DIAGRAM_ESTIMATED_HEIGHT
  );
}

/**
 * A step header is always one line: `CliHeaderRowView` never wraps, it
 * truncates the step name and model label instead, so its height depends only
 * on the font size. That fixed height is also what keeps the sticky copy at one
 * header line.
 */
function estimateCliHeaderHeight(outputFontSize: number): number {
  // sm font size (FS-1) with the inherited body line-height (1.4), matching the
  // header's text-[cy-output-font-size-sm] class.
  // The header's icons scale with it (`.cy-output-scaled`) and stay shorter
  // than that line.
  return (outputFontSize - 1) * 1.4 + HEADER_VERTICAL_CHROME;
}

/**
 * Whether a finished step's stats row shows its duration. A script's verdict
 * row, rendered just above, already shows it, so the stats row leaves it out.
 * Shared by the stats row and its height estimate.
 */
export function statsRowShowsElapsed(output: CliOutputType): boolean {
  return (
    !output.isStreaming &&
    output.elapsed !== undefined &&
    output.scriptVerdict === undefined
  );
}

function estimateStatsRowHeight(
  row: StatsRow,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  const parts: string[] = [];
  if (row.output.tokens) {
    const { prompt, completion } = row.output.tokens;
    parts.push(`Tokens: ${prompt} in / ${completion} out`);
  }
  if (row.output.structured?.metadata?.sessionId) {
    parts.push(`Session: ${row.output.structured.metadata.sessionId}`);
  }
  if (statsRowShowsElapsed(row.output)) {
    parts.push(`${row.output.elapsed}s`);
  }
  if (!row.output.isStreaming && row.outputText) {
    parts.push(getStepCopyLabels(isScriptOutput(row.output)).button);
  }
  if (parts.length === 0) {
    return 0;
  }

  const lineCount = estimateWrappedLineCount(
    parts.join(" | "),
    outputContentWidth,
    Math.max(11, outputFontSize - 1),
    {
      chrome: STATS_HORIZONTAL_CHROME,
      charWidthMultiplier: 0.56,
    }
  );
  return (
    Math.max(1, lineCount) * Math.max(16, (outputFontSize - 1) * 1.45) +
    STATS_VERTICAL_CHROME
  );
}

/**
 * Script-output slices render exactly like a raw `plain-response` block, so
 * they must be estimated with the same calibration — the only difference is
 * that the block's vertical chrome belongs to the run as a whole, not to each
 * slice. Splitting it across the first and last slice keeps a multi-row run the
 * same total height as the single row it replaced, so nothing drifts when the
 * user expands or the stream crosses a segment boundary.
 */
function estimateScriptOutputHeight(
  row: ScriptOutputRow,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  const verticalChrome =
    (row.isFirstSegment ? OUTPUT_BLOCK_VERTICAL_CHROME / 2 : 0) +
    (row.isLastSegment ? OUTPUT_BLOCK_VERTICAL_CHROME / 2 : 0);
  const noticeLineHeight = Math.max(16, outputFontSize * 1.55);
  const toggleHeight = row.tailToggle ? noticeLineHeight : 0;
  const cutHeight = row.outputCut ? noticeLineHeight : 0;

  return (
    estimateTextBlockHeight(row.text, outputContentWidth, outputFontSize, {
      verticalChrome,
    }) +
    toggleHeight +
    cutHeight
  );
}

function estimateCollapsedScriptVerdictHeight(
  row: ScriptVerdictRow,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  const verdict = row.verdict;
  const actualPreview = buildCollapsedOutputPreview(verdict.actual, {
    expanded: false,
    maxLines: DEFAULT_COLLAPSED_OUTPUT_MAX_LINES,
    maxChars: DEFAULT_COLLAPSED_OUTPUT_MAX_CHARS,
  });
  const summaryText = [
    verdict.outcome,
    verdict.compareSource,
    verdict.operator,
    verdict.expected == null ? "" : `expected ${verdict.expected}`,
    `actual ${actualPreview.visibleText.replace(/\s+/g, " ") || "∅"}`,
    verdict.actionDetail ?? verdict.action,
    `${(verdict.durationMs / 1000).toFixed(1)}s`,
  ]
    .filter(Boolean)
    .join(" · ");

  return Math.max(
    36,
    estimateTextBlockHeight(
      summaryText,
      outputContentWidth,
      Math.max(11, outputFontSize - 1),
      {
        charWidthMultiplier: 0.56,
        lineHeightMultiplier: 1.45,
        verticalChrome: 8,
        chrome: OUTPUT_ROW_HORIZONTAL_PADDING + 8,
      }
    )
  );
}

/**
 * Height of a ● header line (or a short one-line block that renders like one).
 * Uses the ● block's real geometry: `leading-relaxed` at the base font size
 * over `my-2`, with only the row's own `px-(--spacing-md)` taken out
 * horizontally — ToolCallBlock adds no padding of its own.
 */
/**
 * `BackgroundWorkHoldOutput` truncates every line, so its height is its line
 * count: the headline, then per task a name line plus a command line when the
 * task has one, with the list's top margin; `my-2` wraps the whole row.
 */
function estimateBackgroundWorkHoldHeight(
  data: BackgroundWorkHoldData,
  outputFontSize: number
): number {
  const taskLines = data.pendingTasks.reduce(
    (lines, task) => lines + (getBackgroundTaskLabel(task).command ? 2 : 1),
    0
  );
  const listChrome = taskLines > 0 ? 4 : 0;
  return (1 + taskLines) * toolCallLineHeight(outputFontSize) + listChrome + 16;
}

function estimateTerminalSummaryHeight(
  text: string,
  outputContentWidth: number | undefined,
  outputFontSize: number,
  verticalChrome = TOOL_CALL_BLOCK_VERTICAL_CHROME
): number {
  const lineCount = estimateWrappedLineCount(
    text,
    outputContentWidth,
    outputFontSize,
    {
      chrome: OUTPUT_ROW_HORIZONTAL_PADDING,
      charWidthMultiplier: 0.6,
    }
  );
  return (
    Math.max(1, lineCount) * toolCallLineHeight(outputFontSize) + verticalChrome
  );
}

function estimateFileOperationHeaderHeight(
  actionLabel: string,
  path: string,
  outputContentWidth: number | undefined,
  outputFontSize: number,
  error?: string
): number {
  return (
    estimateFileOperationHeaderLines(
      actionLabel,
      path,
      outputContentWidth,
      outputFontSize
    ) *
      toolCallLineHeight(outputFontSize) +
    (error
      ? Math.max(
          1,
          estimateWrappedLineCount(error, outputContentWidth, outputFontSize, {
            chrome: OUTPUT_ROW_HORIZONTAL_PADDING,
            charWidthMultiplier: 0.6,
          })
        ) * toolResultLineHeight(outputFontSize)
      : 0) +
    TOOL_CALL_BLOCK_VERTICAL_CHROME
  );
}

function estimateBashOutputHeight(
  event: CliEvent,
  outputContentWidth: number | undefined,
  outputFontSize: number,
  expansion?: OutputRowBashExpansionState,
  maxResultLines = DEFAULT_COLLAPSED_OUTPUT_MAX_LINES,
  maxResultCharacters = BASH_RESULT_MAX_CHARS
): number {
  const data = event.data as {
    command?: string;
    output?: string;
    error?: string;
    status?: string;
  };
  // TOOL_CALL_LINE has no whitespace-pre-wrap, so \n in the command string
  // collapses to a space in rendering. Flatten before estimating to avoid
  // counting each embedded newline as a separate visual line.
  const commandText = (
    sanitizeTerminalOutput(data.command ?? "").trim() || "command unavailable"
  ).replace(/\n/g, " ");
  const commandPreview = buildCollapsedSingleLinePreview(commandText, {
    expanded: expansion?.commandExpanded ?? false,
    maxChars: DEFAULT_COLLAPSED_COMMAND_MAX_CHARS,
  });
  // TOOL_CALL_TERMINAL has my-2=16px total vertical margin (captured via
  // flow-root). Split as 8px for command + 8px for result = 16px total.
  let totalHeight = estimateTerminalSummaryHeight(
    commandPreview.visibleText,
    outputContentWidth,
    outputFontSize,
    TOOL_CALL_BLOCK_HALF_VERTICAL_CHROME
  );

  const isCompleted =
    data.status === undefined ||
    data.status === OPERATION_STATUS.COMPLETED ||
    data.status === OPERATION_STATUS.FAILED;
  if (!isCompleted) {
    return totalHeight + TOOL_CALL_BLOCK_HALF_VERTICAL_CHROME;
  }

  // Match BashOutput.tsx duplicate detection: when output and error are
  // identical after stripping whitespace, only the error section renders.
  const normalizedOutput = normalizeTextForLayout(
    sanitizeTerminalOutput(data.output ?? "")
  );
  const normalizedError = normalizeTextForLayout(
    sanitizeTerminalOutput(data.error ?? "")
  );
  const isDuplicate =
    normalizedOutput.trim().length > 0 &&
    normalizedOutput.trim() === normalizedError.trim();
  const contentsToEstimate = isDuplicate
    ? [
        {
          content: normalizedError,
          expanded: expansion?.errorExpanded ?? false,
        },
      ]
    : [
        {
          content: normalizedOutput,
          expanded: expansion?.outputExpanded ?? false,
        },
        {
          content: normalizedError,
          expanded: expansion?.errorExpanded ?? false,
        },
      ];

  for (const { content, expanded } of contentsToEstimate) {
    // Skip empty/whitespace-only content — BashOutput sanitizes ANSI codes
    // which often leaves blank-only error streams that don't render.
    if (!content || content.trim().length === 0) continue;
    const preview = buildCollapsedOutputPreview(content, {
      expanded,
      maxLines: maxResultLines,
      maxChars: maxResultCharacters,
    });
    totalHeight +=
      (estimateWrappedLineCount(
        stripTrailingNewline(preview.visibleText),
        outputContentWidth,
        outputFontSize - 1,
        {
          chrome:
            OUTPUT_ROW_HORIZONTAL_PADDING +
            toolResultPrefixWidth(outputFontSize),
          charWidthMultiplier: 0.6,
        }
      ) +
        getCollapsibleOutputChromeLineCount(preview, expanded)) *
      toolResultLineHeight(outputFontSize);
  }

  return totalHeight + TOOL_CALL_BLOCK_HALF_VERTICAL_CHROME;
}

/**
 * AskUserQuestion has no measured DOM geometry to calibrate against yet (it's
 * a new row kind), so this follows the same shape as the other ● block
 * estimators — header line + a wrapped-line estimate per rendered text piece —
 * and relies on the virtualizer's post-measurement correction for the rest.
 */
function estimateAskUserQuestionHeight(
  data: AskUserQuestionData,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  const smFontSize = Math.max(11, outputFontSize - 1);
  const detailChrome = OUTPUT_ROW_HORIZONTAL_PADDING + 12;
  const detailLine = (text: string) =>
    Math.max(
      1,
      estimateWrappedLineCount(text, outputContentWidth, smFontSize, {
        chrome: detailChrome,
        charWidthMultiplier: 0.58,
      })
    ) * toolResultLineHeight(outputFontSize);

  let height =
    TOOL_CALL_BLOCK_VERTICAL_CHROME + toolCallLineHeight(outputFontSize);

  for (const question of data.questions) {
    height +=
      Math.max(
        1,
        estimateWrappedLineCount(
          question.question,
          outputContentWidth,
          outputFontSize,
          { chrome: OUTPUT_ROW_HORIZONTAL_PADDING, charWidthMultiplier: 0.6 }
        )
      ) * toolCallLineHeight(outputFontSize);

    for (const option of question.options) {
      height += detailLine(
        option.description
          ? `${option.label}: ${option.description}`
          : option.label
      );
      if (option.label === question.answer && option.preview) {
        height +=
          option.preview.split("\n").length *
          toolResultLineHeight(outputFontSize);
      }
    }

    const answerIsCustomReply =
      question.answer &&
      !question.options.some((option) => option.label === question.answer);
    if (answerIsCustomReply) {
      height += detailLine(question.answer!);
    }
    if (question.notes) {
      height += detailLine(question.notes);
    }

    height += 6;
  }

  if (data.declined) {
    height += toolResultLineHeight(outputFontSize);
    if (data.declined.feedback) {
      height += detailLine(data.declined.feedback);
    }
  }

  return height;
}

function estimateStructuredTextHeight(
  row: StructuredEventRow,
  fullContentWidth: number | undefined,
  outputFontSize: number
): number {
  // ● blocks render inside ToolCallBlock, whose gutter column narrows every
  // line — header text and body alike. Non-block events (text, thinking, the
  // compaction/follow-up dividers, a bare tool result) keep the full width.
  const gutter = toolCallGutterWidth(outputFontSize);
  const outputContentWidth =
    fullContentWidth != null ? fullContentWidth - gutter : undefined;

  switch (row.event.type) {
    case CLI_EVENT_TYPES.TEXT: {
      const text = (row.event.data as { text?: string }).text ?? "";
      return row.rawTextOutput
        ? estimateTextBlockHeight(text, fullContentWidth, outputFontSize)
        : estimateMarkdownBlockHeight(text, fullContentWidth, outputFontSize);
    }
    case CLI_EVENT_TYPES.THINKING: {
      const text = (row.event.data as { text?: string }).text ?? "";
      // A redacted block with no summary renders its label alone.
      const contentHeight = text
        ? estimateTextBlockHeight(text, fullContentWidth, outputFontSize, {
            chrome: OUTPUT_ROW_HORIZONTAL_CHROME,
            charWidthMultiplier: 0.56,
            lineHeightMultiplier: 1.6,
            verticalChrome: THINKING_CONTENT_VERTICAL_CHROME,
          })
        : 0;
      return (
        THINKING_LABEL_HEIGHT + contentHeight + THINKING_OUTER_VERTICAL_CHROME
      );
    }
    case CLI_EVENT_TYPES.TERMINAL_OUTPUT: {
      const data = row.event.data as { text?: string };
      return estimateTextBlockHeight(
        data.text ?? "",
        fullContentWidth,
        outputFontSize,
        {
          charWidthMultiplier: 0.6,
          lineHeightMultiplier: 1.5,
          verticalChrome: 32,
        }
      );
    }
    case CLI_EVENT_TYPES.BASH_COMMAND:
      return estimateBashOutputHeight(
        row.event,
        outputContentWidth,
        outputFontSize,
        row.bashExpansion,
        row.collapsedToolOutputLineCount,
        row.collapsedToolOutputMaxCharacters
      );
    case CLI_EVENT_TYPES.FILE_EDIT: {
      const data = row.event.data as { path?: string; error?: string };
      return estimateFileOperationHeaderHeight(
        "Edited",
        data.path ?? "file",
        outputContentWidth,
        outputFontSize,
        data.error
      );
    }
    case CLI_EVENT_TYPES.FILE_WRITE: {
      const data = row.event.data as {
        path?: string;
        error?: string;
      };
      return estimateFileOperationHeaderHeight(
        fileWriteActionLabelForBytes(getFileWriteContentBytes(row.event)),
        data.path ?? "file",
        outputContentWidth,
        outputFontSize,
        data.error
      );
    }
    case CLI_EVENT_TYPES.FILE_READ: {
      const data = row.event.data as { path?: string; error?: string };
      return estimateFileOperationHeaderHeight(
        "Read",
        data.path ?? "file",
        outputContentWidth,
        outputFontSize,
        data.error
      );
    }
    case CLI_EVENT_TYPES.FILE_DELETE: {
      const data = row.event.data as { path?: string; error?: string };
      return estimateFileOperationHeaderHeight(
        "Delete file:",
        data.path ?? "file",
        outputContentWidth,
        outputFontSize,
        data.error
      );
    }
    case CLI_EVENT_TYPES.TOOL_RESULT: {
      const data = row.event.data as {
        result?: { success: boolean; output?: string; error?: string };
      };
      const content =
        (!data.result?.success && data.result?.error) ||
        data.result?.output ||
        (data.result?.success ? "Success" : "Failed") ||
        "";
      return estimateTextBlockHeight(
        content.slice(0, 200),
        fullContentWidth,
        outputFontSize,
        {
          charWidthMultiplier: 0.6,
          lineHeightMultiplier: 1.55,
          verticalChrome: 14,
        }
      );
    }
    case CLI_EVENT_TYPES.COMPACTION: {
      const data = row.event.data as {
        trigger?: string;
        preTokens?: number;
        postTokens?: number;
      };
      const label = `Conversation compacted (${data.trigger ?? "unknown"}) ${
        data.preTokens != null && data.postTokens != null
          ? `${data.preTokens} -> ${data.postTokens} tokens`
          : ""
      }`.trim();
      return estimateTerminalSummaryHeight(
        label,
        fullContentWidth,
        outputFontSize,
        18
      );
    }
    case CLI_EVENT_TYPES.FOLLOW_UP_RESUMED: {
      return estimateTerminalSummaryHeight(
        "Follow-up",
        fullContentWidth,
        outputFontSize,
        18
      );
    }
    case CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD: {
      return estimateBackgroundWorkHoldHeight(
        row.event.data as BackgroundWorkHoldData,
        outputFontSize
      );
    }
    case CLI_EVENT_TYPES.BACKGROUND_WORK_ABANDONED: {
      return estimateTerminalSummaryHeight(
        getBackgroundWorkAbandonedNotice(
          (row.event.data as BackgroundWorkAbandonedData).pendingTasks
        ),
        fullContentWidth,
        outputFontSize,
        16
      );
    }
    case CLI_EVENT_TYPES.ASK_USER_QUESTION: {
      const data = row.event.data as AskUserQuestionData;
      return estimateAskUserQuestionHeight(
        data,
        outputContentWidth,
        outputFontSize
      );
    }
    default:
      return 64;
  }
}

/** The row with a stub's event replaced by its layout stand-in; other rows as they are. */
function withLayoutEvent(row: StructuredEventRow): StructuredEventRow {
  const event = getLayoutEvent(row.event);
  return event === row.event ? row : { ...row, event };
}

function estimateBaseStructuredEventHeight(
  stubOrFullRow: StructuredEventRow,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  const row = withLayoutEvent(stubOrFullRow);
  if (row.toolCall) {
    return estimateToolCallStructuredEventHeight(
      row,
      outputFontSize,
      outputContentWidth
    );
  }

  if (row.diff && !row.hideDiff) {
    return row.diff.renderPlan.totalHeight;
  }

  return estimateStructuredTextHeight(row, outputContentWidth, outputFontSize);
}

function estimateDiffStructuredEventHeight(
  row: StructuredEventRow,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  if (!row.diff || row.hideDiff) {
    return estimateBaseStructuredEventHeight(
      row,
      outputContentWidth,
      outputFontSize
    );
  }
  return row.diff.renderPlan.totalHeight;
}

function estimateToolCallStructuredEventHeight(
  row: StructuredEventRow,
  outputFontSize: number,
  outputContentWidth?: number
): number {
  const body = getToolCallBody(row.event);
  if (!body || !row.toolCall) {
    return 64;
  }

  if (row.event.type === CLI_EVENT_TYPES.MCP_TOOL_CALL) {
    const data = row.event.data as McpToolCallData;
    const resolved = resolveCtrlYokeToolView(data);
    if (resolved) {
      if (outputContentWidth == null && row.toolCall.customViewHeight != null) {
        return row.toolCall.customViewHeight;
      }
      return resolved.view.estimateHeight(
        resolved.params,
        resolved.result,
        data,
        row.toolCall.expansion,
        outputContentWidth == null
          ? undefined
          : outputContentWidth - toolCallGutterWidth(outputFontSize),
        outputFontSize
      );
    }
  }
  // When content width is known, recompute with wrapping-aware estimation —
  // renderPlan.totalHeight was built without content width and underestimates
  // heavily for tool calls with long output lines (whitespace-pre-wrap).
  if (row.toolCall.renderPlan && outputContentWidth == null) {
    return row.toolCall.renderPlan.totalHeight;
  }
  return estimateGenericToolCallHeight(
    body.parameters,
    body.result,
    row.toolCall.expansion,
    outputFontSize,
    outputContentWidth == null
      ? undefined
      : outputContentWidth - toolCallGutterWidth(outputFontSize),
    row.collapsedToolOutputLineCount
  );
}

// ── Parallel group header layout ───────────────────────────────────────────
// `ParallelGroupHeaderRowView` sets its text in `text-xs`, so its
// line height and text widths follow the output font size; the pane width
// matters too, by wrapping the summary line or the chip row.
//   <div class="mx-2 mb-1 rounded-sm px-2 py-1.5 text-xs">
//     <div class="flex flex-wrap gap-x-2 gap-y-1">  ← title / counts / undo
//     <div class="mt-1 flex flex-wrap gap-1">       ← All + member chips
const PARALLEL_GROUP_HEADER_VERTICAL_CHROME = 16; // py-1.5 (12) + mb-1 (4)
const PARALLEL_GROUP_HEADER_HORIZONTAL_CHROME = 32; // mx-2 (16) + px-2 (16)
const PARALLEL_GROUP_HEADER_CHIP_VERTICAL_CHROME = 6; // py-0.5 (4) + border (2)
const PARALLEL_GROUP_HEADER_CHIP_ROW_GAP = 4; // mt-1, and gap-y-1 between wrapped rows
const PARALLEL_GROUP_HEADER_CHIP_HORIZONTAL_CHROME = 14; // px-1.5 (12) + border (2)
const PARALLEL_GROUP_HEADER_SUMMARY_GAP = 8; // gap-x-2
// Beside a codicon, which is as wide as a chrome line is tall (.cy-output-scaled).
const PARALLEL_GROUP_HEADER_ACTION_ICON_GAP = 4; // gap-1
const PARALLEL_GROUP_HEADER_PIN_PADDING = 8; // StepHeaderPinButton: px-1
const PARALLEL_GROUP_HEADER_CHIP_GAP = 4; // gap-1
// Per px of font size, measured on 12px proportional UI text (6.4px a character)
// in the same VS Code font stack the rest of the chrome uses. Deliberately a touch wide: under-counting a wrap
// makes the pane jump, over-counting only leaves a gap the measurement closes.
const PARALLEL_GROUP_HEADER_CHAR_WIDTH_RATIO = 6.4 / 12;

function parallelGroupHeaderTextWidth(
  text: string,
  outputFontSize: number
): number {
  return (
    text.length * (outputFontSize - 1) * PARALLEL_GROUP_HEADER_CHAR_WIDTH_RATIO
  );
}

/** Greedy `flex-wrap` line count for a row of unbreakable items. */
function countWrappedFlexLines(
  itemWidths: readonly number[],
  availableWidth: number,
  gap: number
): number {
  let lines = 1;
  let used = 0;
  for (const itemWidth of itemWidths) {
    const advance = used === 0 ? itemWidth : gap + itemWidth;
    if (used > 0 && used + advance > availableWidth) {
      lines += 1;
      used = itemWidth;
      continue;
    }
    used += advance;
  }
  return lines;
}

export function parallelGroupHeaderSummaryText(
  row: Pick<ParallelGroupHeaderRow, "running" | "complete" | "failed">
): string {
  return `${row.running} running · ${row.complete} complete · ${row.failed} failed`;
}

export function parallelGroupStepCount(
  group: Pick<ParallelGroupDefinition, "startIndex" | "endIndex">
): number {
  return group.endIndex - group.startIndex + 1;
}

/**
 * Tooltip for a concurrent group's single change-view affordance.
 *
 * The button keeps the ordinary `Undo N changes` label every other undo
 * surface uses — N counts files, so the group reads the same as a step — and
 * the tooltip is where the group scope is spelled out. A group has one
 * workspace snapshot covering every member, so there is one action and it
 * lives on the group header rather than on any member's CLI header.
 * Single-sourced because both surfaces that offer it (the header and the
 * minimap's per-member entry, which exists before the header does) explain it
 * the same way.
 */
export function parallelGroupActionTooltip(
  label: string,
  stepCount: number
): string {
  return `${label} across ${stepCount} parallel steps`;
}

// OUTPUT_STEP_LEAD_BLOCK_BASE: py-sm (12) + mb-sm (6); the lead gap is 0.
const CHILD_RUN_ROW_VERTICAL_CHROME = 18;

/** Lines of the sm font a running child's live window is tall. */
const CHILD_LIVE_WINDOW_LINES = 10;

/** A running child's live window height; fixed while it runs. */
function childLiveWindowHeight(outputFontSize: number): number {
  // sm font with the body line-height (1.4), like the child's summary row.
  return Math.round(
    CHILD_LIVE_WINDOW_LINES * Math.max(11, outputFontSize - 1) * 1.4
  );
}

/**
 * `OutputSectionLabel`: one xs line at the body line height (1.4) plus its top
 * padding (`pt-2`). A Hide/Show button on it is taller than the text.
 */
function sectionLabelRowHeight(
  outputFontSize: number,
  hasButton = false
): number {
  const lineHeight = (outputFontSize - 2) * 1.4;
  return (
    8 +
    (hasButton
      ? Math.max(lineHeight, outputVisibilityButtonHeight(outputFontSize))
      : lineHeight)
  );
}

/**
 * The status line, plus one line for the worktree summary when the row has
 * one, truncated to one line. The status line wraps on a narrow pane and the
 * virtualizer's measurement corrects that.
 */
function estimateChildRunRowHeight(
  row: SubWorkflowChildRow,
  outputFontSize: number
): number {
  const display = buildChildRunRowDisplay(row.child);
  const lines = 1 + (display.worktree.length > 0 ? 1 : 0);
  // sm font with the body line-height (1.4), like the prompt block.
  const lineHeight = Math.max(11, outputFontSize - 1) * 1.4;
  return CHILD_RUN_ROW_VERTICAL_CHROME + lines * lineHeight;
}

interface ChildRunRowGroup {
  target: OutputMessageTarget;
  rows: ChildRunRowData[];
}

/** The output target a child row belongs to: its launching step or finalStep pass. */
export function childRunRowTarget(
  row: ChildRunRowData,
  steps: readonly WorkflowStep[]
): OutputMessageTarget | undefined {
  if (row.pass !== undefined) {
    return { kind: FINAL_STEP_PHASES.FINAL_STEP, index: row.pass - 1 };
  }
  const index = steps.findIndex(
    (step) =>
      step._runtime?.stepId !== undefined &&
      step._runtime.stepId === row.stepId &&
      stepMatchesChildSegment(step._runtime.stepId, row.child.segment)
  );
  return index < 0 ? undefined : { kind: FINAL_STEP_PHASES.QUEUE, index };
}

/** Child rows grouped by their step's target key, attempts in the host's order. */
function groupChildRunRows(
  childRunRows: readonly ChildRunRowData[] | undefined,
  steps: readonly WorkflowStep[]
): Map<string, ChildRunRowGroup> {
  const groups = new Map<string, ChildRunRowGroup>();
  for (const row of childRunRows ?? []) {
    const target = childRunRowTarget(row, steps);
    if (!target) {
      if (isExecutionBusy(row.executionState)) {
        WebviewLog.debug(
          `[outputRows] running child row matches no step: stepId=${row.stepId} segment=${row.child.segment}`
        );
      }
      continue;
    }
    const key = getTargetKey(target);
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { target, rows: [row] });
  }
  return groups;
}

/**
 * A status line that says nothing about the step having started: not a
 * sub-workflow settlement, not a child placeholder. One can be recorded long
 * before the step runs (editing a pending step's settings while the run is
 * paused writes a settings notice at edit time).
 */
function isPlainStatusMessage(message: OutputMessage): boolean {
  return (
    message.type === OUTPUT_MESSAGE_TYPES.STATUS &&
    !message.isSubWorkflowSettlement &&
    !message.isChildRunPlaceholder
  );
}

/**
 * Orders the messages so that each step's section opens where the step
 * started, not at its earliest status line: the row builder opens a section
 * (and its parallel group's header) at the target's first message. First, a
 * target with child rows and no output of its own gets an inert placeholder at
 * the child's start time. Then a target's plain status lines that came before
 * its first other message move to just ahead of that message. A target whose
 * only messages are plain status lines (a step that never ran) keeps them
 * where they are.
 */
function withMessagesAtStepStart(
  messages: readonly OutputMessage[],
  groups: ReadonlyMap<string, ChildRunRowGroup>
): readonly OutputMessage[] {
  const withPlaceholders = withChildRunPlaceholders(messages, groups);
  const startIndexByTarget = new Map<string, number>();
  for (const [index, message] of withPlaceholders.entries()) {
    if (isPlainStatusMessage(message)) continue;
    const key = getTargetKey(message.target);
    if (!startIndexByTarget.has(key)) startIndexByTarget.set(key, index);
  }
  const heldByTarget = new Map<string, OutputMessage[]>();
  const result: OutputMessage[] = [];
  for (const [index, message] of withPlaceholders.entries()) {
    const key = getTargetKey(message.target);
    const startIndex = startIndexByTarget.get(key);
    if (startIndex === undefined || index > startIndex) {
      result.push(message);
    } else if (index < startIndex) {
      const held = heldByTarget.get(key) ?? [];
      held.push(message);
      heldByTarget.set(key, held);
    } else {
      result.push(...(heldByTarget.get(key) ?? []), message);
      heldByTarget.delete(key);
    }
  }
  return result;
}

/**
 * Adds an inert message for each target that has child rows and no output of
 * its own, at the child's start time, so the row builder opens that step's
 * section (anchor, label, rows) in chronological place. Plain status lines do
 * not count as output: they say nothing about when the step started.
 */
function withChildRunPlaceholders(
  messages: readonly OutputMessage[],
  groups: ReadonlyMap<string, ChildRunRowGroup>
): readonly OutputMessage[] {
  const present = new Set(
    messages
      .filter((message) => !isPlainStatusMessage(message))
      .map((message) => getTargetKey(message.target))
  );
  const missing = [...groups.entries()].filter(([key]) => !present.has(key));
  if (missing.length === 0) return messages;
  const result = [...messages];
  const startOf = (group: ChildRunRowGroup) =>
    group.rows.find((row) => row.startedAt !== undefined)?.startedAt;
  for (const [, group] of missing.sort(
    ([, left], [, right]) =>
      (startOf(left) ?? Infinity) - (startOf(right) ?? Infinity)
  )) {
    const at = startOf(group);
    const position =
      at === undefined
        ? result.length
        : result.findIndex((message) => message.timestamp > at);
    const timestamp = at ?? result[result.length - 1]?.timestamp ?? 0;
    result.splice(position < 0 ? result.length : position, 0, {
      type: OUTPUT_MESSAGE_TYPES.STATUS,
      target: group.target,
      timestamp,
      isChildRunPlaceholder: true,
      data: {
        message: "",
        severity: STATUS_MESSAGE_SEVERITY.INFO,
        timestamp: "",
        timestampMs: timestamp,
      },
    });
  }
  return result;
}

function estimateParallelGroupHeaderHeight(
  row: ParallelGroupHeaderRow,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  const lineHeight = outputChromeLineHeight(outputFontSize);
  const textWidth = (text: string) =>
    parallelGroupHeaderTextWidth(text, outputFontSize);
  const availableWidth = resolveContentWidth(
    outputContentWidth,
    PARALLEL_GROUP_HEADER_HORIZONTAL_CHROME
  );
  // The trailing actions are one flex item: the sticky-header pin, then the
  // change viewer when the group has changes.
  const actionsWidth =
    lineHeight +
    PARALLEL_GROUP_HEADER_PIN_PADDING +
    (row.promptUndo && row.promptUndo.summary.total > 0
      ? PARALLEL_GROUP_HEADER_SUMMARY_GAP +
        textWidth(row.promptUndo.summary.label) +
        lineHeight +
        PARALLEL_GROUP_HEADER_ACTION_ICON_GAP
      : 0);
  const summaryItems = [
    ...[formatParallelStepsLabel(row), parallelGroupHeaderSummaryText(row)].map(
      textWidth
    ),
    actionsWidth,
  ];
  const chipItems = [
    PARALLEL_GROUP_HEADER_LABELS.ALL_CHIP,
    ...row.members.map((member) => `${member.stepIndex + 1} ${member.label}`),
  ].map(
    (label) => textWidth(label) + PARALLEL_GROUP_HEADER_CHIP_HORIZONTAL_CHROME
  );

  const summaryLines = countWrappedFlexLines(
    summaryItems,
    availableWidth,
    PARALLEL_GROUP_HEADER_SUMMARY_GAP
  );
  const chipLines = countWrappedFlexLines(
    chipItems,
    availableWidth,
    PARALLEL_GROUP_HEADER_CHIP_GAP
  );

  return (
    PARALLEL_GROUP_HEADER_VERTICAL_CHROME +
    summaryLines * lineHeight +
    (summaryLines - 1) * PARALLEL_GROUP_HEADER_CHIP_ROW_GAP +
    PARALLEL_GROUP_HEADER_CHIP_ROW_GAP +
    chipLines * (lineHeight + PARALLEL_GROUP_HEADER_CHIP_VERTICAL_CHROME) +
    (chipLines - 1) * PARALLEL_GROUP_HEADER_CHIP_ROW_GAP
  );
}

interface RowHeightEstimateCacheEntry {
  contentWidth: number | undefined;
  fontSize: number;
  height: number;
}

/**
 * Memo for `estimateOutputRowHeight`, keyed on the row object.
 *
 * The virtualizer rebuilds its entire measurements array every time a single
 * row reports a size, calling `estimateSize` for every row from the lowest
 * changed index to the end of the list — so on a 6,000-row workflow one
 * measured row costs thousands of estimates, several times per commit. Those
 * estimates are not cheap: a Bash row re-sanitizes its event's whole output
 * (tens of KB is normal) to size a preview of a few hundred characters. Profiled
 * cold, a single pass over 4,800 rows costs ~190ms on a desktop, which is what
 * put 600-2500ms React commits in the phone logs for panes holding only 3-13
 * mounted rows.
 *
 * Keying on the row object rather than `row.key` is what makes a stale hit
 * impossible: `buildOutputRows` constructs rows fresh and never mutates one, so
 * a row whose content or expansion state changed is necessarily a different
 * object. Geometry is the only estimate input that lives outside the row, so it
 * is stored alongside and revalidated — compared field-wise rather than through
 * a composite key so a full pass allocates nothing.
 */
const rowHeightEstimateCache = new WeakMap<
  OutputRenderRow,
  RowHeightEstimateCacheEntry
>();

export function estimateOutputRowHeight(
  row: OutputRenderRow,
  outputFontSize = 13,
  outputContentWidth?: number
): number {
  const cached = rowHeightEstimateCache.get(row);
  if (
    cached !== undefined &&
    cached.fontSize === outputFontSize &&
    cached.contentWidth === outputContentWidth
  ) {
    return cached.height;
  }

  // Rows at a CLI group's edges get extra padding from OutputRow's wrapper, and
  // a row that opens an activity slice gets ActivityAttribution's label above
  // it. Only rows that carry the flags are wrapped, so both are safe to add
  // unconditionally — and the group padding is the whole story behind the
  // persistent bias on `stats` (always a group's last row) and `cli-header`
  // (always its first).
  const contentWidth =
    row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.subagent
      ? outputContentWidth != null
        ? outputContentWidth -
          row.subagent.depth * SUBAGENT_ROW_INDENT_PX -
          SUBAGENT_ROW_HORIZONTAL_CHROME
        : undefined
      : outputContentWidth;
  const height =
    estimateOutputRowContentHeight(row, outputFontSize, contentWidth) +
    outputRowGroupPadding(
      row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL
        ? { ...row, groupEnd: true }
        : row
    ) +
    outputRowActivityChrome(row, outputFontSize) +
    (row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
    row.subagent?.showLabel
      ? outputVisibilityButtonHeight(outputFontSize)
      : 0);
  rowHeightEstimateCache.set(row, {
    contentWidth: outputContentWidth,
    fontSize: outputFontSize,
    height,
  });
  return height;
}

function estimateOutputRowContentHeight(
  row: OutputRenderRow,
  outputFontSize: number,
  outputContentWidth?: number
): number {
  switch (row.rowKind) {
    case OUTPUT_ROW_KINDS.STEP_ANCHOR:
      return 1;
    case OUTPUT_ROW_KINDS.HEADLESS_APPROVAL:
      return headlessApprovalRowHeight(outputFontSize);
    case OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER:
      return estimateParallelGroupHeaderHeight(
        row,
        outputContentWidth,
        outputFontSize
      );
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER:
      return estimateCliHeaderHeight(outputFontSize);
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD:
      return estimateChildRunRowHeight(row, outputFontSize);
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL:
      return sectionLabelRowHeight(outputFontSize, true);
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW:
      return row.heightPx;
    case OUTPUT_ROW_KINDS.STEP_HIDDEN:
      return stepHiddenRowHeight(outputFontSize);
    case OUTPUT_ROW_KINDS.FILTERED_RUN:
      return filteredRunRowHeight(row, outputFontSize, outputContentWidth);
    case OUTPUT_ROW_KINDS.FINAL_STEP_LABEL:
      return sectionLabelRowHeight(outputFontSize);
    case OUTPUT_ROW_KINDS.STATUS:
      return estimateTextBlockHeight(
        row.status.message,
        outputContentWidth,
        outputFontSize,
        {
          charWidthMultiplier: 0.56,
          lineHeightMultiplier: 1.45,
          verticalChrome: STATUS_ROW_VERTICAL_CHROME,
        }
      );
    case OUTPUT_ROW_KINDS.CLI_HEADER:
      return estimateCliHeaderHeight(outputFontSize);
    case OUTPUT_ROW_KINDS.PROMPT:
      // OUTPUT_BLOCK_BASE: font-mono sm font, body line-height:1.4, py-sm+my-sm=24px chrome.
      // chrome:32 matches actual horizontal padding (px-md outer + px-sm inner + border-l-3).
      return estimateTextBlockHeight(
        row.text,
        outputContentWidth,
        outputFontSize - 1,
        {
          charWidthMultiplier: 0.6,
          lineHeightMultiplier: 1.4,
          verticalChrome: 24,
          chrome: 32,
          wrapAtWords: true,
        }
      );
    case OUTPUT_ROW_KINDS.CLI_COMMAND:
    case OUTPUT_ROW_KINDS.SCRIPT_COMMAND:
      // OUTPUT_BLOCK_BASE: font-mono sm font, body line-height:1.4, py-sm+my-sm=24px chrome.
      // chrome:32 matches actual horizontal padding (px-md outer + px-sm inner + border-l-3).
      return estimateCliCommandRowHeight(
        row,
        outputContentWidth,
        outputFontSize
      );
    case OUTPUT_ROW_KINDS.ERROR:
      return estimateTextBlockHeight(
        `${row.timestamp ? `[${row.timestamp}] ` : ""}Error: ${row.errorMessage}`,
        outputContentWidth,
        outputFontSize,
        {
          charWidthMultiplier: 0.58,
          lineHeightMultiplier: 1.5,
          verticalChrome: 22,
        }
      );
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE:
      return row.rawTextOutput
        ? estimateTextBlockHeight(row.text, outputContentWidth, outputFontSize)
        : estimateMarkdownBlockHeight(
            row.text,
            outputContentWidth,
            outputFontSize
          );
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT:
      return estimateScriptOutputHeight(
        row,
        outputContentWidth,
        outputFontSize
      );
    case OUTPUT_ROW_KINDS.SCRIPT_VERDICT:
      return row.expanded
        ? 220
        : estimateCollapsedScriptVerdictHeight(
            row,
            outputContentWidth,
            outputFontSize
          );
    case OUTPUT_ROW_KINDS.STATS:
      return estimateStatsRowHeight(row, outputContentWidth, outputFontSize);
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      return row.diff
        ? estimateDiffStructuredEventHeight(
            row,
            outputContentWidth,
            outputFontSize
          )
        : estimateBaseStructuredEventHeight(
            row,
            outputContentWidth,
            outputFontSize
          );
  }
}

function estimateCliCommandRowHeight(
  row: CliCommandRow | ScriptCommandRow,
  outputContentWidth: number | undefined,
  outputFontSize: number
): number {
  return estimateTextBlockHeight(
    formatCliCommandDisplay(
      row.command,
      row.workingDirectory,
      row.sentToRunningTerminal
    ),
    outputContentWidth,
    outputFontSize - 1,
    {
      charWidthMultiplier: 0.6,
      lineHeightMultiplier: 1.4,
      verticalChrome: 24,
      chrome: 32,
      wrapAtWords: true,
    }
  );
}

export function estimateOutputDiffBlockHeight(
  row: StructuredEventRow,
  _outputFontSize = 13
): number {
  if (!row.diff || row.hideDiff) {
    return row.estimateSize;
  }
  return row.diff.renderPlan.diffBlockHeight;
}

interface ScriptOutputRowsRequest {
  rows: OutputRenderRow[];
  /** Row keys are derived from this; must be unique per attempt and phase. */
  baseKey: string;
  target: OutputMessageTarget;
  text: string;
  scriptSource: ScriptOutputSource | undefined;
  expansionState?: ReadonlyMap<string, boolean>;
  /** The host cut this output to its tail (`ScriptOutputRow.outputCut`). */
  outputCutLine?: number;
}

function getScriptOutputCutLine(
  scriptOutput: { stdout?: string; stderr?: string } | undefined,
  cut: { stdout: boolean; stderr: boolean } | undefined
): number | undefined {
  if (!cut || (!cut.stdout && !cut.stderr)) return undefined;
  if (cut.stdout) return 0;
  const stdout = sanitizeTerminalOutput(scriptOutput?.stdout ?? "");
  return stdout ? `${stdout}\n`.trimStart().split("\n").length - 1 : 0;
}

/**
 * Emits a script's output as bounded slices, capped to its tail until the
 * user expands it. While the script runs the tail is what the user watches,
 * and withholding the rest keeps an append's cost proportional to the window;
 * once it has finished, a long output would otherwise fill the pane.
 *
 * Collapsed and expanded slices deliberately use disjoint key prefixes: a key
 * that survived the toggle would keep the measured height of whatever it used
 * to hold, and the two states put very different text at the same index.
 */
function pushScriptOutputRows({
  rows,
  baseKey,
  target,
  text,
  scriptSource,
  expansionState,
  outputCutLine,
}: ScriptOutputRowsRequest): void {
  // Treat row construction as the final UI boundary. Live dashboard messages
  // are sanitized before delivery, but sanitizing the accumulated text here
  // also covers restored/legacy data and escape sequences split across chunks.
  const sanitizedText = sanitizeTerminalOutput(text);
  const toggleKey = `${baseKey}:tail-toggle`;
  const expanded = expansionState?.get(toggleKey) ?? false;
  const tailWindow = expanded
    ? null
    : takeTrailingLines(sanitizedText, SCRIPT_OUTPUT_LINES_PER_ROW);
  const visibleText = tailWindow ? tailWindow.text : sanitizedText;
  const hiddenLineCount = tailWindow?.hiddenLineCount ?? 0;
  let segments = splitTextIntoLineSegments(
    visibleText,
    SCRIPT_OUTPUT_LINES_PER_ROW
  );
  const cutLineInWindow =
    outputCutLine !== undefined ? outputCutLine - hiddenLineCount : -1;
  const lines =
    cutLineInWindow > 0 ? stripTrailingNewline(visibleText).split("\n") : [];
  if (cutLineInWindow > 0 && cutLineInWindow < lines.length) {
    // Start a new slice at the cut so the marker sits above its first line.
    const splitSegments: string[] = [];
    for (let start = 0; start < lines.length;) {
      const end = Math.min(
        start + SCRIPT_OUTPUT_LINES_PER_ROW,
        cutLineInWindow > start ? cutLineInWindow : lines.length
      );
      splitSegments.push(lines.slice(start, end).join("\n"));
      start = end;
    }
    segments = splitSegments;
  }
  if (segments.length === 0) {
    return;
  }

  // The toggle earns its line only when it has something to reveal or undo.
  const showTailToggle = hiddenLineCount > 0 || expanded;

  for (const [index, segment] of segments.entries()) {
    const isLastSegment = index === segments.length - 1;
    const firstVisibleLine =
      hiddenLineCount +
      segments
        .slice(0, index)
        .reduce((count, item) => count + item.split("\n").length, 0);
    rows.push({
      // A cut can split the collapsed tail into two slices; keep keys unique.
      key: tailWindow
        ? `${baseKey}:tail${index === 0 ? "" : index}`
        : `${baseKey}:segment${index}`,
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
      target,
      text: segment,
      fullText: sanitizedText,
      scriptSource,
      isFirstSegment: index === 0,
      isLastSegment,
      // Above the earliest line kept, so not while lines are hidden.
      ...(outputCutLine !== undefined && outputCutLine === firstVisibleLine
        ? { outputCut: true }
        : {}),
      tailToggle:
        showTailToggle && isLastSegment
          ? { key: toggleKey, hiddenLineCount, expanded }
          : undefined,
      estimateSize: 120,
    });
  }
}

/** Build inputs a structured event row's derived layout (`diff`, `toolCall`) reads. */
export type StructuredEventLayoutInput = Pick<
  BuildOutputRowsInput,
  | "diffCollapseState"
  | "diffExpansionState"
  | "toolCallExpansionState"
  | "defaultDiffCollapsed"
  | "diffViewType"
  | "outputFontSize"
  | "outputContentWidth"
  | "wordWrap"
>;

interface StructuredEventLayoutContext {
  rowKey: string;
  diffKeyBase: string | undefined;
  hideDiff: boolean;
  workspaceSnapshot: WorkspaceSnapshot | undefined;
  collapsedToolOutputLineCount: number | undefined;
}

function isDiffEventType(type: CliEvent["type"]): boolean {
  return (
    type === CLI_EVENT_TYPES.FILE_EDIT ||
    type === CLI_EVENT_TYPES.FILE_WRITE ||
    type === CLI_EVENT_TYPES.FILE_DELETE
  );
}

/**
 * The fields of a structured event row derived from its event's content: the
 * diff meta (stats and render plan) and the tool-call meta (expansion and
 * render plan). The single source for both `buildOutputRows` and
 * `fillStructuredEventRowBody`, so a row rebuilt from a fetched body is the
 * row the full build would have produced. A stub is laid out from its
 * recorded shape (runViewStubLayout.ts).
 */
function deriveStructuredEventLayout(
  event: CliEvent,
  context: StructuredEventLayoutContext,
  input: StructuredEventLayoutInput
): Pick<StructuredEventRow, "diff" | "toolCall"> {
  const layoutEvent = getLayoutEvent(event);
  const { rowKey, diffKeyBase } = context;
  const diffExpandedGaps =
    diffKeyBase !== undefined
      ? input.diffExpansionState.get(diffKeyBase)
      : undefined;
  const isDiffCollapsed =
    (diffKeyBase !== undefined
      ? input.diffCollapseState.get(diffKeyBase)
      : undefined) ?? input.defaultDiffCollapsed;
  const diffStats =
    diffKeyBase !== undefined &&
    !context.hideDiff &&
    isDiffEventType(event.type)
      ? computeOutputDiffStats(layoutEvent, context.workspaceSnapshot, {
          viewType: input.diffViewType ?? "unified",
          collapsed: isDiffCollapsed,
          expandedGaps: diffExpandedGaps,
          outputFontSize: input.outputFontSize,
          outputContentWidth: input.outputContentWidth,
          wordWrap: input.wordWrap,
        })
      : null;
  const diffKey =
    diffStats && diffStats.added + diffStats.removed > 0 ? diffKeyBase : null;
  const toolCallBody = getToolCallBody(layoutEvent);
  const toolCallExpansion = toolCallBody
    ? (input.toolCallExpansionState.get(rowKey) ??
      DEFAULT_TOOL_CALL_EXPANSION_STATE)
    : undefined;
  const outputFontSize = input.outputFontSize ?? DEFAULT_OUTPUT_FONT_SIZE;
  const toolCallRenderPlan = toolCallBody
    ? buildToolCallRenderPlan({
        ...toolCallBody,
        expansion: toolCallExpansion,
        outputFontSize: input.outputFontSize,
        outputContentWidth:
          input.outputContentWidth != null
            ? input.outputContentWidth - toolCallGutterWidth(outputFontSize)
            : undefined,
        maxResultLines: context.collapsedToolOutputLineCount,
      })
    : undefined;
  let customToolCallHeight: number | undefined;
  if (event.type === CLI_EVENT_TYPES.MCP_TOOL_CALL) {
    const data = layoutEvent.data as McpToolCallData;
    const resolved = resolveCtrlYokeToolView(data);
    customToolCallHeight = resolved
      ? resolved.view.estimateHeight(
          resolved.params,
          resolved.result,
          data,
          toolCallExpansion ?? DEFAULT_TOOL_CALL_EXPANSION_STATE,
          undefined,
          outputFontSize
        )
      : undefined;
  }
  return {
    diff:
      diffKey && diffStats
        ? {
            key: diffKey,
            addedLines: diffStats.added,
            removedLines: diffStats.removed,
            runs: diffStats.runs,
            isCollapsed: isDiffCollapsed,
            expandedGaps: diffExpandedGaps,
            renderPlan: diffStats.renderPlan,
          }
        : undefined,
    toolCall:
      toolCallExpansion && toolCallRenderPlan
        ? {
            expansion: toolCallExpansion,
            renderPlan: toolCallRenderPlan,
            customViewHeight: customToolCallHeight,
          }
        : undefined,
  };
}

/**
 * The published row for `row` with its event replaced by `event` (a stub
 * filled from its fetched body, or the stub again after its page is evicted):
 * same key and every other field, with the event-derived layout and the
 * height estimate recomputed against `input`, the input `row` was built with.
 * This is the per-row half of a page arrival; nothing else in the run is
 * re-projected (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Rendering a row
 * without its body").
 */
export function rebuildStructuredEventRowWithEvent(
  row: StructuredEventRow,
  event: CliEvent,
  input: StructuredEventLayoutInput
): StructuredEventRow {
  const rebuilt: StructuredEventRow = {
    ...row,
    event,
    ...deriveStructuredEventLayout(
      event,
      {
        rowKey: row.key,
        diffKeyBase: row.diffKeyBase,
        hideDiff: row.hideDiff,
        workspaceSnapshot: row.workspaceSnapshot,
        collapsedToolOutputLineCount: row.collapsedToolOutputLineCount,
      },
      input
    ),
  };
  // Published warm, like every row `buildOutputRows` returns.
  rebuilt.estimateSize = estimateOutputRowHeight(
    rebuilt,
    input.outputFontSize,
    input.outputContentWidth
  );
  return rebuilt;
}

function buildParallelGroupHeaderRow(
  input: BuildOutputRowsInput,
  group: ParallelGroupDefinition
): ParallelGroupHeaderRow {
  const memberIndices = Array.from(
    { length: group.endIndex - group.startIndex + 1 },
    (_, offset) => group.startIndex + offset
  );
  const statusOf = (stepIndex: number) => input.steps[stepIndex]?.status;
  const isRunning = (stepIndex: number) =>
    input.activeStepIndices?.includes(stepIndex) === true ||
    statusOf(stepIndex) === STEP_STATUS.RUNNING ||
    statusOf(stepIndex) === STEP_STATUS.SENT;
  const members = memberIndices.map((stepIndex) => ({
    stepIndex,
    targetKey: getTargetKey({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: stepIndex,
    }),
    label: getStepName(input.steps[stepIndex], `Step ${stepIndex + 1}`),
  }));
  const hiddenCount = members.filter((member) =>
    input.hiddenTargetKeys?.has(member.targetKey)
  ).length;
  const hiddenAttemptKeys = [...(input.hiddenAttemptKeys ?? [])];
  const hasHiddenAttempt = (targetKey: string) =>
    hiddenAttemptKeys.some((key) => isAttemptKeyOfTarget(key, targetKey));
  const row: ParallelGroupHeaderRow = {
    key: `parallel-group:${group.id}`,
    rowKind: OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER,
    // The group's undo and its identity both belong to the first member, which
    // is where the group-wide workspace snapshot is stored.
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: group.startIndex },
    groupId: group.id,
    startIndex: group.startIndex,
    endIndex: group.endIndex,
    members: members.map((member) => ({
      ...member,
      // Soloed = every other member filtered out, which is exactly what
      // `soloOutputTargets` writes when the chip is pressed.
      isSoloed:
        hiddenCount === members.length - 1 &&
        input.hiddenTargetKeys?.has(member.targetKey) !== true &&
        !hasHiddenAttempt(member.targetKey),
    })),
    running: memberIndices.filter(isRunning).length,
    complete: memberIndices.filter(
      (stepIndex) => statusOf(stepIndex) === STEP_STATUS.COMPLETED
    ).length,
    failed: memberIndices.filter(
      (stepIndex) =>
        statusOf(stepIndex) === STEP_STATUS.FAILED ||
        statusOf(stepIndex) === STEP_STATUS.CANCELLED
    ).length,
    isAllVisible:
      hiddenCount === 0 &&
      !members.some((member) => hasHiddenAttempt(member.targetKey)),
    // Replaced by the published-copy pass at the end of `buildOutputRows`,
    // which is also where the group-undo affordance has landed by then.
    estimateSize: 0,
  };
  return row;
}

/**
 * The rows under a child attempt's summary, built the way the child's own view
 * builds its output (from the tail the host sends) and adopted into the
 * parent's step: a fixed-height window of its last events while it runs,
 * what it ended with once it stopped. They share the parent's layout and the
 * diff collapse default, so a diff in them follows the output pane's collapse
 * setting; their expansion state lives in the parent's maps under the
 * attempt's key prefix.
 */
function buildChildOutputRows(
  input: BuildOutputRowsInput,
  child: ChildRunRowData,
  childKey: string,
  target: OutputMessageTarget
): OutputRenderRow[] {
  const prefix = childLatestKeyPrefix(childKey);
  const latest = child.latestOutput;
  const live = isExecutionBusy(child.executionState);
  // No kind, scope or subagent filter reaches in here: the tail is a short
  // summary, not the child's output, which has its own filters when opened.
  const builtRows = latest
    ? buildOutputRows({
        allMessages: mapOrderedHistoryEntriesToMessages(
          latest.orderedEntries,
          latest.activityEntries
        ),
        steps: [],
        finalStep: null,
        streamingChunks: {},
        finalStepStreamingChunks: {},
        isExecutionActive: live,
        showChangeActions: false,
        isViewingHistory: true,
        historyOutputs: null,
        workspaceSnapshots: {},
        finalStepWorkspaceSnapshots: {},
        undoRecords: {},
        diffCollapseState: withoutKeyPrefix(input.diffCollapseState, prefix),
        diffExpansionState: withoutKeyPrefix(input.diffExpansionState, prefix),
        toolCallExpansionState: withoutKeyPrefix(
          input.toolCallExpansionState,
          prefix
        ),
        bashExpansionState: withoutKeyPrefix(input.bashExpansionState, prefix),
        scriptVerdictExpansionState: withoutKeyPrefix(
          input.scriptVerdictExpansionState,
          prefix
        ),
        scriptOutputExpansionState: withoutKeyPrefix(
          input.scriptOutputExpansionState,
          prefix
        ),
        defaultDiffCollapsed: input.defaultDiffCollapsed,
        diffViewType: input.diffViewType,
        outputFontSize: input.outputFontSize,
        outputContentWidth: input.outputContentWidth,
        collapsedToolOutputLineCount: input.collapsedToolOutputLineCount,
        wordWrap: input.wordWrap,
        cutScriptOutputKeys: new Map(
          (latest.cutScriptOutput ?? []).map(({ key, stdout, stderr }) => [
            key,
            { stdout, stderr },
          ])
        ),
      }).rows
    : [];
  const labelRow = (label: string): SubWorkflowLatestLabelRow => ({
    key: `${childKey}:latest`,
    rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
    target,
    label,
    childKey,
    child: child.child,
    childName: child.name,
    hidden: input.hiddenChildOutputKeys?.has(childKey) === true,
    estimateSize: 0,
  });
  if (live) {
    const windowRows = selectChildLiveRows(builtRows, prefix, target);
    if (windowRows.length === 0) return [];
    if (input.hiddenChildOutputKeys?.has(childKey))
      return [labelRow(SUB_WORKFLOW_DASHBOARD_LABELS.liveOutput)];
    return [
      labelRow(SUB_WORKFLOW_DASHBOARD_LABELS.liveOutput),
      {
        key: `${childKey}:live`,
        rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW,
        target,
        rows: windowRows,
        heightPx: childLiveWindowHeight(
          input.outputFontSize ?? DEFAULT_OUTPUT_FONT_SIZE
        ),
        estimateSize: 0,
      },
    ];
  }
  const settledRows = selectChildSettledRows(builtRows, child, prefix, target);
  return settledRows.length > 0
    ? [
        labelRow(SUB_WORKFLOW_DASHBOARD_LABELS.latestOutput),
        ...(input.hiddenChildOutputKeys?.has(childKey) ? [] : settledRows),
      ]
    : [];
}

interface OutputAttemptIndex {
  attemptsByTarget: ReadonlyMap<string, readonly OutputAttempt[]>;
  attemptKeyOf: AttemptKeyResolver;
}

export type AttemptKeyResolver = (message: OutputMessage) => string | undefined;

/**
 * The attempt key of a message outside a workflow step, whose attempts are its
 * child runs (`buildOutputRows` resolves those).
 */
export function getMessageAttemptKey(
  message: OutputMessage
): string | undefined {
  // A status without an attempt is about the step, never attempt 0.
  if (
    message.type !== OUTPUT_MESSAGE_TYPES.CLI &&
    message.attemptIndex === undefined
  ) {
    return undefined;
  }
  return getAttemptRowKeyBase(
    getTargetKey(message.target),
    getMessageRunIndex(message),
    message.attemptIndex ?? 0,
    undefined
  );
}

/**
 * The attempts of each step in `messages`. A step with child rows has its
 * child attempts; any other has the attempts its CLI messages name. A paged run
 * view stubs event bodies only, so the list does not depend on the pages
 * loaded.
 */
function indexOutputAttempts(
  messages: readonly OutputMessage[],
  childRowGroups: ReadonlyMap<string, ChildRunRowGroup>
): OutputAttemptIndex {
  const attemptsByTarget = new Map<string, OutputAttempt[]>();
  const attemptsByKey = new Map<string, OutputAttempt>();
  const addAttempt = (targetKey: string, attempt: OutputAttempt) => {
    const attempts = attemptsByTarget.get(targetKey);
    if (attempts) attempts.push(attempt);
    else attemptsByTarget.set(targetKey, [attempt]);
    attemptsByKey.set(attempt.key, attempt);
  };

  for (const [targetKey, group] of childRowGroups) {
    for (const child of group.rows) {
      addAttempt(targetKey, {
        key: childOutputKey(targetKey, child),
        label: formatChildRunAttemptLabel(child.child.attempt),
        childAttempt: child.child.attempt,
        latestTimestampMs: Math.max(
          child.startedAt ?? 0,
          child.completedAt ?? 0,
          ...(child.latestOutput?.orderedEntries ?? []).map(
            (entry) => entry.timestampMs
          ),
          ...(child.latestOutput?.activityEntries ?? []).map(
            (entry) => entry.timestampMs
          )
        ),
      });
    }
  }

  const attemptKeyOf = (message: OutputMessage): string | undefined => {
    const targetKey = getTargetKey(message.target);
    const isCli = message.type === OUTPUT_MESSAGE_TYPES.CLI;
    const group = childRowGroups.get(targetKey);
    if (group && message.isSubWorkflowSettlement) {
      const settled =
        message.subWorkflowOutput &&
        settlementChildKey(message.subWorkflowOutput);
      const child = group.rows.find(
        (row) => formatChildRunSelector([row.child]) === settled
      );
      return child && childOutputKey(targetKey, child);
    }
    if (!group) return getMessageAttemptKey(message);
    // A status without an attempt is about the step, never attempt 0.
    if (!isCli && message.attemptIndex === undefined) return undefined;
    const child = findCheckedChildRow(group.rows, message);
    return child && childOutputKey(targetKey, child);
  };

  for (const message of messages) {
    if (message.type !== OUTPUT_MESSAGE_TYPES.CLI) continue;
    const targetKey = getTargetKey(message.target);
    if (childRowGroups.has(targetKey)) continue;
    const key = attemptKeyOf(message)!;
    if (attemptsByKey.has(key)) continue;
    const runIndex = getMessageRunIndex(message);
    const attemptIndex = message.attemptIndex ?? 0;
    addAttempt(targetKey, {
      key,
      label: formatExecutionBadge(runIndex, attemptIndex, true),
      runIndex,
      attemptIndex,
      latestTimestampMs: message.timestamp,
    });
  }
  for (const message of messages) {
    const key = attemptKeyOf(message);
    const attempt = key === undefined ? undefined : attemptsByKey.get(key);
    if (attempt && message.timestamp > attempt.latestTimestampMs) {
      attempt.latestTimestampMs = message.timestamp;
    }
  }

  return { attemptsByTarget, attemptKeyOf };
}

/**
 * The child attempt that a workflow step's script or status is about. Child
 * attempts count from 1 across every run of the step, but the parent's attempt
 * index restarts with each re-run, so a re-run's child is found by time: a
 * pre-condition or worktree setup runs before its child, the rest after it
 * started.
 */
function findCheckedChildRow(
  rows: readonly ChildRunRowData[],
  message: OutputMessage
): ChildRunRowData | undefined {
  if (getMessageRunIndex(message) === 0) {
    return rows.find(
      (row) => row.child.attempt === (message.attemptIndex ?? 0) + 1
    );
  }
  const runsBeforeChild =
    message.phase === EXECUTION_PHASES.PRE_CONDITION ||
    message.phase === EXECUTION_PHASES.WORKTREE_SETUP;
  return runsBeforeChild
    ? rows.find((row) => (row.startedAt ?? 0) >= message.timestamp)
    : rows
        .filter((row) => (row.startedAt ?? Infinity) <= message.timestamp)
        .pop();
}

function getMessageRunIndex(message: OutputMessage): number {
  const output =
    message.type === OUTPUT_MESSAGE_TYPES.CLI
      ? ((message.aggregate ?? message.data) as CliOutputType)
      : undefined;
  return message.runIndex ?? output?.runIndex ?? 0;
}

/** The structured events a message contributes (activity slice or aggregate). */
export function messageEvents(message: OutputMessage): readonly CliEvent[] {
  return message.isActivity
    ? (message.activityEvents ?? [])
    : ((message.data as CliOutputType).structured?.events ?? []);
}

/**
 * The key a child attempt's output is hidden under (`hiddenChildOutputKeys`),
 * and the prefix of every row the attempt emits. One builder for the row
 * builder and the Filter drawer's facets.
 */
export function childOutputKey(
  targetKey: string,
  child: Pick<ChildRunRowData, "child">
): string {
  return `${childOutputKeyPrefix(targetKey)}${formatChildRunSelector([child.child])}`;
}

/** What the keys of a step's child attempts (and their rows) start with. */
export function childOutputKeyPrefix(targetKey: string): string {
  return `${targetKey}:child:`;
}

/** One subagent in a row's parent chain, innermost first. */
export interface SubagentChainLink {
  groupKey: string;
  attribution: SubagentAttribution;
}

export interface SubagentResolver {
  /** A structured event row's subagent metadata; `showLabel` is set later. */
  metadata(
    event: CliEvent,
    targetKey: string
  ): StructuredEventRow["subagent"] | undefined;
  /** The attribution's group and every ancestor group, innermost first. */
  chain(attribution: SubagentAttribution): readonly SubagentChainLink[];
  /** The groups a spawn card's call launched; undefined for any other event. */
  spawnGroups(event: CliEvent): StructuredEventRow["spawnGroups"];
  identity(link: SubagentChainLink, targetKey: string): FilteredRunSubagent;
}

/**
 * Names, depths, ordinals and ancestor chains of the subagents in one build.
 * Chains are memoized per group and ordinals per step target, computed only
 * for targets that render an attributed row, since this runs on every live
 * append.
 */
export function createSubagentResolver(
  spawnEvents: ReadonlyMap<string, CliEvent>,
  getCliMessages: () => readonly OutputMessage[]
): SubagentResolver {
  const chains = new Map<string, SubagentChainLink[]>();
  const ordinalsByTarget = new Map<string, Map<string, string>>();
  let eventsByTarget: Map<string, CliEvent[]> | undefined;
  const ordinalsFor = (targetKey: string): Map<string, string> => {
    const cached = ordinalsByTarget.get(targetKey);
    if (cached) return cached;
    if (!eventsByTarget) {
      eventsByTarget = new Map();
      for (const message of getCliMessages()) {
        const key = getTargetKey(message.target);
        const events = eventsByTarget.get(key) ?? [];
        for (const event of messageEvents(message)) events.push(event);
        eventsByTarget.set(key, events);
      }
    }
    const ordinals = assignSubagentOrdinals(
      eventsByTarget.get(targetKey) ?? []
    );
    ordinalsByTarget.set(targetKey, ordinals);
    return ordinals;
  };
  const chain = (attribution: SubagentAttribution): SubagentChainLink[] => {
    const groupKey = subagentGroupKey(attribution);
    const cached = chains.get(groupKey);
    if (cached) return cached;
    const links: SubagentChainLink[] = [{ groupKey, attribution }];
    const seen = new Set<string>([attribution.parentToolCallId]);
    let parent = spawnEvents.get(attribution.parentToolCallId)?.subagent;
    while (parent && !seen.has(parent.parentToolCallId)) {
      seen.add(parent.parentToolCallId);
      links.push({ groupKey: subagentGroupKey(parent), attribution: parent });
      parent = spawnEvents.get(parent.parentToolCallId)?.subagent;
    }
    chains.set(groupKey, links);
    return links;
  };
  const label = (attribution: SubagentAttribution): string =>
    resolveSubagentLabel(
      attribution,
      (
        spawnEvents.get(attribution.parentToolCallId)?.data as
          ToolCall | undefined
      )?.subagentSpawn
    );
  let firstGroupBySpawn: Map<string, string> | undefined;
  const firstAttributedGroup = (spawnId: string): string | undefined => {
    if (!firstGroupBySpawn) {
      firstGroupBySpawn = new Map();
      for (const message of getCliMessages()) {
        for (const event of messageEvents(message)) {
          const attribution = event.subagent;
          if (
            attribution &&
            !firstGroupBySpawn.has(attribution.parentToolCallId)
          ) {
            firstGroupBySpawn.set(
              attribution.parentToolCallId,
              subagentGroupKey(attribution)
            );
          }
        }
      }
    }
    return firstGroupBySpawn.get(spawnId);
  };
  return {
    spawnGroups(event) {
      if (event.type !== CLI_EVENT_TYPES.TOOL_CALL) return undefined;
      const call = event.data as ToolCall;
      if (!call.id || !call.subagentSpawn) return undefined;
      const spawn = call.subagentSpawn;
      const spawnId = call.id;
      const children = spawn.children ?? [];
      return spawnGroupKeys(spawnId, spawn, firstAttributedGroup(spawnId)).map(
        (groupKey, index) => ({
          groupKey,
          label: resolveSubagentLabel(
            { parentToolCallId: spawnId, agentId: children[index]?.agentId },
            spawn
          ),
        })
      );
    },
    metadata(event, targetKey) {
      if (!event.subagent) return undefined;
      const links = chain(event.subagent);
      const groupKey = links[0].groupKey;
      return {
        depth: links.length,
        label: label(event.subagent),
        groupKey,
        ordinal: ordinalsFor(targetKey).get(groupKey),
        showLabel: false,
      };
    },
    chain,
    identity(link, targetKey) {
      return {
        groupKey: link.groupKey,
        label: label(link.attribution),
        ordinal: ordinalsFor(targetKey).get(link.groupKey),
      };
    },
  };
}

/** Group key of rows the main agent produced (every non-event row too). */
const MAIN_AGENT_GROUP_KEY = subagentGroupKey(undefined);
/**
 * Stands in for "the rows above were several groups" when a collapsed stub
 * held more than one, so the next surviving row always shows its label.
 */
const MIXED_SUBAGENT_GROUPS = "\u0000mixed";

const CONTENT_ROW_KINDS: ReadonlySet<OutputRowKind> = new Set([
  OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
  OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
  OUTPUT_ROW_KINDS.PROMPT,
  OUTPUT_ROW_KINDS.CLI_COMMAND,
  OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
  OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
  OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
  OUTPUT_ROW_KINDS.STATUS,
  OUTPUT_ROW_KINDS.ERROR,
]);

function isContentRow(row: OutputRenderRow): boolean {
  if (row.isChildLatestEvent || !CONTENT_ROW_KINDS.has(row.rowKind)) {
    return false;
  }
  return (
    row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
    !STRUCTURAL_CLI_EVENT_TYPES.includes(row.event.type)
  );
}

interface HideDecision {
  reason: OutputFilteredRunReason;
  /** The outermost hidden subagent, for a subagent-hidden row. */
  root?: SubagentChainLink;
  kind: HistoryEventKind | undefined;
}

/** Shared decision for a row or event after its kind and ancestry are known. */
export function decideOutputFilter(
  kind: HistoryEventKind | undefined,
  isSpawnCard: boolean,
  chain: readonly SubagentChainLink[],
  filters: Pick<
    BuildOutputRowsInput,
    "hiddenEventKinds" | "subagentScope" | "hiddenSubagentKeys"
  >
): HideDecision | undefined {
  // Framing, errors, approvals and unanswered questions always show.
  if (kind === undefined && !isSpawnCard) return undefined;
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    if (filters.hiddenSubagentKeys?.has(chain[index].groupKey)) {
      return {
        reason: OUTPUT_FILTERED_RUN_REASONS.SUBAGENT,
        root: chain[index],
        kind,
      };
    }
  }
  if (isSpawnCard) return undefined;
  const hiddenByScope =
    (filters.subagentScope === OUTPUT_SUBAGENT_SCOPES.MAIN &&
      chain.length > 0) ||
    (filters.subagentScope === OUTPUT_SUBAGENT_SCOPES.SUBAGENTS &&
      chain.length === 0);
  return hiddenByScope ||
    (kind !== undefined && filters.hiddenEventKinds?.has(kind))
    ? { reason: OUTPUT_FILTERED_RUN_REASONS.FILTER, kind }
    : undefined;
}

interface OpenFilteredRun {
  row: FilteredRunRow;
  targetKey: string;
  rootKey: string | undefined;
  /** The group of its first row, and its subagent metadata if any. */
  groupKey: string;
  firstSubagent: StructuredEventRow["subagent"];
  mixedGroups: boolean;
}

/** The slice label a stub draws in place of the row it stands for. */
function pickSliceLabel(
  row: OutputRenderRow
): Pick<
  OutputRowBase,
  "activityFirst" | "activityLabel" | "activityName" | "activityStepType"
> {
  return row.activityFirst
    ? {
        activityFirst: row.activityFirst,
        activityLabel: row.activityLabel,
        activityName: row.activityName,
        activityStepType: row.activityStepType,
      }
    : {};
}

interface FilteredOutputRows {
  rows: OutputRenderRow[];
  /** Only filled when `rows` is a new array. */
  newIndexByOldIndex: number[];
  contentRowCount: number;
  visibleContentRowCount: number;
}

/**
 * Applies the kind, scope and subagent filters to built rows, collapsing each
 * contiguous run of hidden rows into one `FilteredRunRow`, and settles each
 * subagent row's `showLabel` over the rows that render. A post-pass rather
 * than a check at every push, so visible rows are the very rows (and keys) an
 * unfiltered build makes and the virtualizer's measured heights carry across a
 * filter change.
 *
 * A run ends at any visible row (CLI headers and stats rows included, which
 * bound an attempt), at the row ending an attempt (`groupEnd`), at a step
 * change, at a row opening an activity slice, and where the reason changes.
 * Filter-hidden rows merge across subagent groups; subagent-hidden rows group
 * by their hidden root.
 *
 * An event the user hid by itself gets its own stub wherever it would have
 * rendered, in a run the user expanded too. Inside a collapsed run it is just
 * one of the run's rows.
 */
function applyOutputRowFilters(
  rows: OutputRenderRow[],
  input: BuildOutputRowsInput,
  subagents: SubagentResolver,
  getToolCallKinds: () => ReadonlyMap<string, HistoryEventKind>
): FilteredOutputRows {
  const hiddenKinds = input.hiddenEventKinds?.size
    ? input.hiddenEventKinds
    : undefined;
  const scope =
    input.subagentScope && input.subagentScope !== OUTPUT_SUBAGENT_SCOPES.ALL
      ? input.subagentScope
      : undefined;
  const hiddenSubagents = input.hiddenSubagentKeys?.size
    ? input.hiddenSubagentKeys
    : undefined;
  const hiddenEvents = input.hiddenEventKeys?.size
    ? input.hiddenEventKeys
    : undefined;
  const active = !!(hiddenKinds || scope || hiddenSubagents || hiddenEvents);

  let toolCallKinds: ReadonlyMap<string, HistoryEventKind> | undefined;
  const toolCallKind = (id: string) =>
    (toolCallKinds ??= getToolCallKinds()).get(id);
  const decide = (row: OutputRenderRow): HideDecision | undefined => {
    if (row.isChildLatestEvent) return undefined;
    const kind = outputRowEventKind(row, toolCallKind);
    const isSpawnCard = isSubagentSpawnRow(row);
    const attribution =
      row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
        ? row.event.subagent
        : undefined;
    return decideOutputFilter(
      kind,
      isSpawnCard,
      attribution ? subagents.chain(attribution) : [],
      input
    );
  };

  const out: OutputRenderRow[] = [];
  const newIndexByOldIndex: number[] = [];
  let contentRowCount = 0;
  let visibleContentRowCount = 0;
  // The previous rendered event row's group. Parent rows end a run, so a
  // child resuming after them is labelled again.
  let previousGroup: string | undefined;
  let run: OpenFilteredRun | undefined;

  const emit = (row: OutputRenderRow, oldIndex: number) => {
    if (
      row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
      !row.isChildLatestEvent
    ) {
      const group = row.subagent?.groupKey;
      if (row.subagent) row.subagent.showLabel = group !== previousGroup;
      previousGroup = group;
    }
    if (active) {
      newIndexByOldIndex[oldIndex] = out.length;
      out.push(row);
    }
  };
  /** The kind of a row the user hid by itself; undefined when they did not. */
  const handHiddenKind = (row: OutputRenderRow) =>
    hiddenEvents &&
    !row.isChildLatestEvent &&
    hiddenEvents.has(outputEventKey(row.key))
      ? outputRowEventKind(row, toolCallKind)
      : undefined;
  const emitHiddenEvent = (row: OutputRenderRow, kind: HistoryEventKind) => {
    const key = hiddenEventStubKey(outputEventKey(row.key));
    const previous = out[out.length - 1];
    if (
      previous?.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN &&
      previous.key === key
    ) {
      // Another slice of the same script output.
      previous.hiddenRows?.push(row);
      if (row.groupEnd) previous.groupEnd = true;
      return;
    }
    const isEventRow = row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT;
    const subagent = isEventRow ? row.subagent : undefined;
    const startsGroup = !!subagent && subagent.groupKey !== previousGroup;
    if (isEventRow) previousGroup = subagent?.groupKey;
    out.push({
      key,
      rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
      target: row.target,
      ...pickOutputAttempt(row),
      reason: OUTPUT_FILTERED_RUN_REASONS.EVENT,
      hiddenCount: 1,
      kindCounts: { [kind]: 1 },
      expanded: false,
      hiddenRows: [row],
      hiddenDiffRows: isEventRow && row.diff ? [row] : undefined,
      depth: subagent?.depth ?? 0,
      // It takes over the strip only where the event would have drawn one.
      subagent: startsGroup
        ? {
            groupKey: subagent.groupKey,
            label: subagent.label,
            ordinal: subagent.ordinal,
          }
        : undefined,
      ...pickSliceLabel(row),
      groupStart: row.groupStart,
      groupEnd: row.groupEnd,
      estimateSize: 0,
    });
  };
  const closeRun = () => {
    if (!run) return;
    const { row } = run;
    if (
      row.reason === OUTPUT_FILTERED_RUN_REASONS.FILTER &&
      // Expanded, the rows it shows carry their own strips.
      !row.expanded &&
      !run.mixedGroups &&
      run.firstSubagent
    ) {
      row.subagent = {
        groupKey: run.firstSubagent.groupKey,
        label: run.firstSubagent.label,
        ordinal: run.firstSubagent.ordinal,
      };
    }
    // A collapsed stub counts as a row of its group; an expanded one leaves
    // labelling to the rows it shows.
    if (!row.expanded) {
      previousGroup = run.mixedGroups
        ? MIXED_SUBAGENT_GROUPS
        : run.groupKey === MAIN_AGENT_GROUP_KEY
          ? undefined
          : run.groupKey;
    }
    run = undefined;
  };

  for (const [index, row] of rows.entries()) {
    const isContent = isContentRow(row);
    if (isContent) contentRowCount += 1;
    const decision = active ? decide(row) : undefined;
    if (!decision) {
      closeRun();
      const hiddenKind = handHiddenKind(row);
      if (hiddenKind) {
        emitHiddenEvent(row, hiddenKind);
        continue;
      }
      emit(row, index);
      if (isContent) visibleContentRowCount += 1;
      continue;
    }
    const targetKey = getTargetKey(row.target);
    const rowSubagent =
      row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT
        ? row.subagent
        : undefined;
    const rowGroupKey = rowSubagent?.groupKey ?? MAIN_AGENT_GROUP_KEY;
    const rowDepth = rowSubagent?.depth ?? 0;
    if (
      !run ||
      run.row.reason !== decision.reason ||
      run.targetKey !== targetKey ||
      run.rootKey !== decision.root?.groupKey ||
      row.activityFirst
    ) {
      closeRun();
      const key = filteredRunRowKey(row.key);
      const expanded = input.expandedHiddenRunKeys?.has(key) ?? false;
      const stub: FilteredRunRow = {
        key,
        rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
        target: row.target,
        reason: decision.reason,
        hiddenCount: 0,
        kindCounts: {},
        expanded,
        depth: rowDepth,
        subagent: decision.root
          ? subagents.identity(decision.root, targetKey)
          : undefined,
        // Collapsed, the stub takes the place of its first row's slice label.
        ...(expanded ? {} : pickSliceLabel(row)),
        groupStart: !expanded && row.groupStart ? true : undefined,
        estimateSize: 0,
      };
      out.push(stub);
      // An expanded subagent stub's strip already names the hidden root, so
      // the first row it shows from that group repeats no strip.
      if (expanded && decision.root) previousGroup = decision.root.groupKey;
      run = {
        row: stub,
        targetKey,
        rootKey: decision.root?.groupKey,
        groupKey: rowGroupKey,
        firstSubagent: rowSubagent,
        mixedGroups: false,
      };
    }
    const stub = run.row;
    stub.hiddenCount += 1;
    if (decision.kind) {
      stub.kindCounts[decision.kind] =
        (stub.kindCounts[decision.kind] ?? 0) + 1;
    }
    stub.depth = Math.min(stub.depth, rowDepth);
    if (rowGroupKey !== run.groupKey) run.mixedGroups = true;
    if (!stub.expanded) {
      (stub.hiddenRows ??= []).push(row);
      // The stub names an attempt only while every hidden row shares it. Compare
      // with the stub alone: a hide can hold thousands of rows.
      if (stub.hiddenRows.length === 1) {
        Object.assign(stub, pickOutputAttempt(row));
      } else if (
        stub.runIndex !== row.runIndex ||
        stub.attemptIndex !== row.attemptIndex
      ) {
        delete stub.runIndex;
        delete stub.attemptIndex;
      }
      if (row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff) {
        (stub.hiddenDiffRows ??= []).push(row);
      }
    }
    if (stub.expanded) {
      const hiddenKind = handHiddenKind(row);
      if (hiddenKind) {
        emitHiddenEvent(row, hiddenKind);
      } else {
        emit(row, index);
        if (isContent) visibleContentRowCount += 1;
      }
    }
    if (row.groupEnd) {
      if (!stub.expanded) stub.groupEnd = true;
      closeRun();
    }
  }
  closeRun();

  return {
    rows: active ? out : rows,
    newIndexByOldIndex,
    contentRowCount,
    visibleContentRowCount,
  };
}

export function buildOutputRows(
  input: BuildOutputRowsInput
): BuildOutputRowsResult {
  const rows: OutputRenderRow[] = [];
  const childRowGroups = groupChildRunRows(input.childRunRows, input.steps);
  // Each step's section opens where the step started: a step with a child row
  // but no message of its own (a child still running has not settled) still
  // needs a place in the stream, and a status line recorded before the step
  // ran must not pull its section ahead of the steps that ran first.
  const allMessages = withMessagesAtStepStart(
    input.allMessages,
    childRowGroups
  );
  const originalMessageIndex = new Map<OutputMessage, number>(
    input.allMessages.map((message, index) => [message, index])
  );
  // A settlement is replaced only when its child's row arrived; one without a
  // row (the host could not read it) keeps its status line rather than vanish.
  const replacedSettlementKeys = new Set(
    [...childRowGroups.values()].flatMap((group) =>
      group.rows.map((row) => formatChildRunSelector([row.child]))
    )
  );
  // OutputSection starts with an unmeasured width of 0. Treat that as unknown,
  // just like undefined, so the discoverable label is present on first paint.
  const showParamsLabel =
    input.outputContentWidth == null ||
    input.outputContentWidth === 0 ||
    input.outputContentWidth >= OUTPUT_SECTION_HEADER_NARROW_THRESHOLD;
  const { attemptsByTarget, attemptKeyOf } = indexOutputAttempts(
    allMessages,
    childRowGroups
  );
  // A hidden step with at most one attempt is a single row in the place of its
  // section; with several, each attempt keeps a row where it ran.
  const isHiddenAsOneRow = (targetKey: string): boolean =>
    input.hiddenTargetKeys?.has(targetKey) === true &&
    (attemptsByTarget.get(targetKey)?.length ?? 0) <= 1;
  const isAttemptHidden = (targetKey: string, attemptKey: string): boolean =>
    input.hiddenTargetKeys?.has(targetKey) === true ||
    input.hiddenAttemptKeys?.has(attemptKey) === true;
  const emittedHiddenAttemptKeys = new Set<string>();
  const pushStepHiddenRow = (
    target: OutputMessageTarget,
    targetKey: string,
    attempt: OutputAttempt | undefined
  ) => {
    const attempts = attemptsByTarget.get(targetKey) ?? [];
    const { stepLabel, stepName } = getStepTargetIdentity(input, target);
    if (attempt) {
      emittedHiddenAttemptKeys.add(attempt.key);
      anchorRowIndexByAttempt.set(attempt.key, rows.length);
    }
    rows.push({
      // The one row of a hidden step keeps the step's key.
      key: isHiddenAsOneRow(targetKey)
        ? `${targetKey}:hidden`
        : `${attempt?.key}:hidden`,
      rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
      target,
      stepLabel,
      stepName,
      attemptKey: attempt?.key,
      attemptLabel: attempts.length > 1 ? attempt?.label : undefined,
      presentAttemptKeys: attempts.map(({ key }) => key),
      ...(attempt?.runIndex === undefined
        ? {}
        : {
            runIndex: attempt.runIndex,
            attemptIndex: attempt.attemptIndex,
          }),
      estimateSize: 0,
    });
  };
  const presentChildOutputKeys = new Set<string>();
  const appendChildRunRows = (
    target: OutputMessageTarget,
    targetKey: string
  ) => {
    const group = childRowGroups.get(targetKey);
    if (!group) return;
    const { stepLabel, stepName } = getStepTargetIdentity(input, target);
    for (const child of group.rows) {
      const childKey = childOutputKey(targetKey, child);
      presentChildOutputKeys.add(childKey);
      if (isAttemptHidden(targetKey, childKey)) {
        pushStepHiddenRow(
          target,
          targetKey,
          attemptsByTarget.get(targetKey)?.find(({ key }) => key === childKey)
        );
        continue;
      }
      // Each attempt opens its own header, as a prompt step's retries do, and
      // the two rows frame one block like a CLI attempt's rows.
      rows.push({
        key: `${childKey}:header`,
        rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
        target,
        child,
        stepLabel,
        stepName: stepName ?? child.name,
        // A lone row of a later attempt (earlier ones omitted or gone) still
        // names its attempt, or it reads as the step's first run.
        showAttempt: group.rows.length > 1 || child.child.attempt !== 1,
        attemptKey:
          group.rows.length > 1 ? childOutputKey(targetKey, child) : undefined,
        presentAttemptKeys:
          group.rows.length > 1
            ? group.rows.map((attempt) => childOutputKey(targetKey, attempt))
            : undefined,
        narrowLayout: !showParamsLabel,
        groupStart: true,
        estimateSize: 0,
      });
      rows.push({
        key: childKey,
        rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
        target,
        child,
        estimateSize: 0,
      });
      rows.push(...buildChildOutputRows(input, child, childKey, target));
      rows[rows.length - 1].groupEnd = true;
    }
  };
  const spawnEvents = new Map<string, CliEvent>();
  for (const message of allMessages) {
    indexSubagentSpawns(messageEvents(message), spawnEvents);
  }
  const subagents = createSubagentResolver(spawnEvents, () =>
    allMessages.filter(
      (message) =>
        message.type === OUTPUT_MESSAGE_TYPES.CLI &&
        (message.isActivity ||
          !activityIdentities.has(outputMessageIdentityKey(message)))
    )
  );
  const stepOutputsMap = new Map<string, CliOutputType[]>();
  const promptChangeSummariesByTarget = new Map<string, PromptChangeSummary>();
  const lastCliIndexPerStep = new Map<string, number>();
  const lastAttemptRowKeyBasePerStep = new Map<string, string>();
  const uniqueTargets = new Map<string, OutputMessageTarget>();
  const stepColorByTargetKey = new Map<string, string | undefined>();
  const firstRowIndexByTarget = new Map<string, number>();
  const anchorRowIndexByTarget = new Map<string, number>();
  const anchorRowIndexByAttempt = new Map<string, number>();
  const parallelGroupHeaderRows = new Map<string, ParallelGroupHeaderRow>();
  const parallelGroupUndoMeta = new Map<string, OutputRowPromptUndoMeta>();
  const approvalsByTargetKey = new Map<
    string,
    { target: OutputMessageTarget; approvals: HeadlessApprovalRequestMessage[] }
  >();
  for (const approval of input.pendingHeadlessApprovals ?? []) {
    if (!Number.isInteger(approval.stepIndex)) continue;
    const target: OutputMessageTarget =
      approval.stepIndex < 0
        ? {
            kind: FINAL_STEP_PHASES.FINAL_STEP,
            index: Math.abs(approval.stepIndex) - 1,
          }
        : { kind: FINAL_STEP_PHASES.QUEUE, index: approval.stepIndex };
    const targetKey = getTargetKey(target);
    const targetApprovals = approvalsByTargetKey.get(targetKey);
    if (targetApprovals) {
      targetApprovals.approvals.push(approval);
    } else {
      approvalsByTargetKey.set(targetKey, { target, approvals: [approval] });
    }
  }
  const approvalRowsAddedForTargets = new Set<string>();
  const collapsedToolOutputLineCount =
    input.collapsedToolOutputLineCount ?? DEFAULT_COLLAPSED_OUTPUT_MAX_LINES;
  // Keyed by full identity, not target — see the matching suppression in
  // `outputProjection.mapOrderedHistoryEntriesToMessages`. A step's condition
  // scripts and its retries share its target, so a target-keyed set hid an
  // aggregate that no activity had replaced.
  const activityIdentities = new Set(
    allMessages
      .filter(
        (message) =>
          message.isActivity &&
          message.activityKind !== OUTPUT_ACTIVITY_KINDS.STATUS
      )
      .map((message) => outputMessageIdentityKey(message))
  );
  const activityStatusTargets = new Set(
    allMessages
      .filter(
        (message) =>
          message.isActivity &&
          message.activityKind === OUTPUT_ACTIVITY_KINDS.STATUS
      )
      .map((message) => getTargetKey(message.target))
  );
  // A lane is coloured by the harness its child run records, as in the
  // steps list and the chip rail.
  const recordedRanWith = indexSubWorkflowRanWith(
    allMessages.flatMap((message) =>
      message.subWorkflowOutput ? [message.subWorkflowOutput] : []
    ),
    input.childRunRows
  );
  const getStepOutputColor = (
    target: OutputMessageTarget
  ): string | undefined => {
    const targetKey = getTargetKey(target);
    const cached = stepColorByTargetKey.get(targetKey);
    if (cached !== undefined) return cached;

    const step =
      target.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? input.finalStep
        : input.steps[target.index];
    if (!step) return undefined;

    const group =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? getParallelGroupForStep(input.parallelGroups, target.index)
        : undefined;
    const groupMembers =
      input.stepColorMode === STEP_COLOR_MODES.HARNESS && group
        ? input.steps
            .slice(group.startIndex, group.endIndex + 1)
            .map((member, offsetInGroup) => ({
              step: member,
              harnessId: resolveEffectiveStepHarness(
                member,
                input.effectiveHarness,
                recordedRanWith
              ),
              offsetInGroup,
            }))
        : undefined;
    const color = resolveStepColor({
      step,
      harnessId: resolveEffectiveStepHarness(
        step,
        input.effectiveHarness,
        recordedRanWith
      ),
      stepIndex:
        target.kind === FINAL_STEP_PHASES.FINAL_STEP
          ? input.steps.length
          : target.index,
      stepColorMode: input.stepColorMode,
      settings: input.harnessColorSettings,
      group,
      offsetInGroup:
        group === undefined ? undefined : target.index - group.startIndex,
      groupMembers,
    });
    stepColorByTargetKey.set(targetKey, color);
    return color;
  };
  let previousActivityTargetKey: string | undefined;
  // The target of the last message that emitted rows, activity or not. A slice
  // whose step already has rows, but which lands under another step's rows,
  // resumes that step's output: an open interactive terminal's follow-up keeps
  // writing after later sequential steps have run, so being outside a parallel
  // group does not mean the output is contiguous.
  let previousRowTargetKey: string | undefined;
  // Attempts (run + attempt, phase-agnostic) whose leading chrome has been
  // emitted. A status activity for an attempt that has not opened yet comes
  // ahead of that attempt's header, so it is not a resume.
  const openedAttempts = new Set<string>();
  const isInParallelGroup = (target: OutputMessageTarget): boolean =>
    target.kind === FINAL_STEP_PHASES.QUEUE &&
    getParallelGroupForStep(input.parallelGroups, target.index) !== undefined;
  const appendHeadlessApprovalRows = (
    target: OutputMessageTarget,
    targetKey: string
  ): void => {
    if (approvalRowsAddedForTargets.has(targetKey)) return;
    approvalRowsAddedForTargets.add(targetKey);
    const targetApprovals = approvalsByTargetKey.get(targetKey)?.approvals;
    if (!targetApprovals) return;

    uniqueTargets.set(targetKey, target);
    const { stepLabel, stepName } = getStepTargetIdentity(input, target);
    for (const approval of targetApprovals) {
      rows.push({
        key: `${targetKey}:headless-approval:${approval.approvalId}`,
        rowKind: OUTPUT_ROW_KINDS.HEADLESS_APPROVAL,
        target,
        approval,
        stepLabel,
        stepName,
        estimateSize: 0,
      });
    }
  };
  // An attempt's chrome belongs to the attempt, not to each activity slice
  // inside it: the header/prompt/command/error open the block and the
  // verdict/stats close it. Emitting them per slice repeated a full CLI header
  // and token footer around every interleaved fragment. Leading chrome goes on
  // the attempt's first slice, trailing chrome on its last.
  const lastActivityMessageIndexByAttempt = new Map<string, number>();
  for (const [messageIndex, message] of allMessages.entries()) {
    if (!message.isActivity || message.type !== OUTPUT_MESSAGE_TYPES.CLI) {
      continue;
    }
    const output = (message.aggregate ?? message.data) as CliOutputType;
    lastActivityMessageIndexByAttempt.set(
      getAttemptRowKeyBase(
        getTargetKey(message.target),
        message.runIndex ?? output.runIndex ?? 0,
        message.attemptIndex ?? 0,
        message.phase
      ),
      messageIndex
    );
  }
  const attemptsWithLeadingChrome = new Set<string>();

  for (const [messageIndex, message] of allMessages.entries()) {
    const targetKey = getTargetKey(message.target);
    if (!uniqueTargets.has(targetKey)) {
      uniqueTargets.set(targetKey, message.target);
    }

    if (message.type === OUTPUT_MESSAGE_TYPES.CLI) {
      const stepOutputs = stepOutputsMap.get(targetKey) ?? [];
      stepOutputs.push((message.aggregate ?? message.data) as CliOutputType);
      stepOutputsMap.set(targetKey, stepOutputs);
      lastCliIndexPerStep.set(targetKey, messageIndex);
      // Keyed by attempt (not raw message index) so a multi-activity attempt's
      // *header* — emitted at the attempt's first message, not its last — can
      // still recognize itself as the step's latest attempt below. Phase is
      // left out: an attempt's condition scripts belong to it, so a trailing
      // end-condition must not take the undo away from the prompt.
      const cliOutput = (message.aggregate ?? message.data) as CliOutputType;
      const runIndex = message.runIndex ?? cliOutput.runIndex ?? 0;
      const attemptIndex = message.attemptIndex ?? 0;
      lastAttemptRowKeyBasePerStep.set(
        targetKey,
        getAttemptRowKeyBase(targetKey, runIndex, attemptIndex, undefined)
      );
    }
  }

  // Undo actions belong to the *target*, not to the message being rendered:
  // every input here is per-target, and `stepOutputsMap` is fully populated by
  // the pass above before the row loop starts, so the answer cannot change
  // mid-loop. `computePromptChangeSummary` walks every structured event of every
  // attempt the target owns, so calling it per message re-derives one constant
  // answer thousands of times. Measured in the hosted dashboard on an 18-step
  // run (4 653 messages, 19 targets) that was 6 413 ms of a 6 527 ms build —
  // 98 % of it — across 4 652 calls with 19 distinct answers between them.
  const getPromptChangeSummaryForTarget = (
    key: string,
    outputs: CliOutputType[],
    record: UndoRecord | undefined,
    snapshot: WorkspaceSnapshot | undefined
  ): PromptChangeSummary => {
    const cached = promptChangeSummariesByTarget.get(key);
    if (cached) return cached;
    const computed = computePromptChangeSummary(outputs, record, snapshot);
    promptChangeSummariesByTarget.set(key, computed);
    return computed;
  };

  for (const [messageIndex, message] of allMessages.entries()) {
    const target = message.target;
    const targetKey = getTargetKey(target);
    const isFirstForTarget = !firstRowIndexByTarget.has(targetKey);
    if (isFirstForTarget) {
      // Opens the group's section, ahead of the first member to produce output
      // — which is not necessarily the first member. Anchors are recorded
      // afterwards so navigation still lands on the step, not on the header.
      const parallelGroup =
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? getParallelGroupForStep(input.parallelGroups, target.index)
          : undefined;
      if (parallelGroup && !parallelGroupHeaderRows.has(parallelGroup.id)) {
        const headerRow = buildParallelGroupHeaderRow(input, parallelGroup);
        parallelGroupHeaderRows.set(parallelGroup.id, headerRow);
        rows.push(headerRow);
      }
      firstRowIndexByTarget.set(targetKey, rows.length);
      anchorRowIndexByTarget.set(targetKey, rows.length);
      rows.push({
        key: `${targetKey}:anchor`,
        rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
        target,
        estimateSize: 1,
      });
      if (isHiddenAsOneRow(targetKey)) {
        appendHeadlessApprovalRows(target, targetKey);
        pushStepHiddenRow(
          target,
          targetKey,
          attemptsByTarget.get(targetKey)?.[0]
        );
        continue;
      }
      // A hidden step's rows name it, so it needs no label of its own.
      if (
        target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
        !input.hiddenTargetKeys?.has(targetKey)
      ) {
        rows.push({
          key: `${targetKey}:final-step-label`,
          rowKind: OUTPUT_ROW_KINDS.FINAL_STEP_LABEL,
          target,
          label: formatFinalPassLabel(target.index + 1),
          estimateSize: 24,
        });
      }
      appendHeadlessApprovalRows(target, targetKey);
      appendChildRunRows(target, targetKey);
    }

    if (isHiddenAsOneRow(targetKey)) continue;
    if (message.isChildRunPlaceholder) continue;

    const attemptKeyOfMessage = attemptKeyOf(message);
    const attempt =
      attemptKeyOfMessage === undefined
        ? undefined
        : attemptsByTarget
            .get(targetKey)
            ?.find(({ key }) => key === attemptKeyOfMessage);
    if (attempt && isAttemptHidden(targetKey, attempt.key)) {
      // One row at the attempt's first message; its later slices add nothing.
      if (!emittedHiddenAttemptKeys.has(attempt.key)) {
        pushStepHiddenRow(target, targetKey, attempt);
        // The row interrupts whatever another step was writing.
        previousActivityTargetKey = targetKey;
        previousRowTargetKey = targetKey;
      }
      continue;
    }
    // What names no listed attempt is about the step, and hides with it.
    if (input.hiddenTargetKeys?.has(targetKey)) continue;

    if (message.type === OUTPUT_MESSAGE_TYPES.STATUS) {
      if (
        message.isSubWorkflowSettlement &&
        message.subWorkflowOutput &&
        replacedSettlementKeys.has(
          settlementChildKey(message.subWorkflowOutput) ?? ""
        )
      )
        continue;
      if (
        !message.isActivity &&
        !message.isSubWorkflowSettlement &&
        activityStatusTargets.has(targetKey)
      )
        continue;
      const activityFirst =
        message.isActivity && previousActivityTargetKey !== targetKey;
      // A status has no header of its own, so the CLI path's leading-chrome
      // check becomes "its step has already opened its first attempt": one
      // that precedes that header is not resuming anything.
      const resumesAfterOtherStep =
        !isFirstForTarget &&
        previousRowTargetKey !== targetKey &&
        openedAttempts.has(getAttemptRowKeyBase(targetKey, 0, 0, undefined));
      const stampActivityFirst =
        message.isActivity &&
        (resumesAfterOtherStep || (isInParallelGroup(target) && activityFirst));
      if (message.isActivity) previousActivityTargetKey = targetKey;
      previousRowTargetKey = targetKey;
      rows.push({
        // Positional in the caller's messages, not in the placeholder-augmented
        // array, so a placeholder appearing or leaving never re-keys later rows.
        key: `${targetKey}:status:${originalMessageIndex.get(message) ?? messageIndex}`,
        rowKind: OUTPUT_ROW_KINDS.STATUS,
        target,
        status: message.data as OutputStatusMessage,
        ...sequenceOrigin(message),
        ...(message.attemptIndex !== undefined
          ? {
              runIndex: message.runIndex ?? 0,
              attemptIndex: message.attemptIndex,
            }
          : {}),
        activityKey: message.activityKey,
        ...(stampActivityFirst
          ? getActivityAttribution(getStepTargetIdentity(input, target))
          : {}),
        estimateSize: 36,
      });
      continue;
    }

    if (
      !message.isActivity &&
      activityIdentities.has(outputMessageIdentityKey(message))
    ) {
      continue;
    }

    const aggregateOutput = (message.aggregate ??
      message.data) as CliOutputType;
    let output = aggregateOutput;
    const groupStartIndex = rows.length;
    const isFinalStep = target.kind === FINAL_STEP_PHASES.FINAL_STEP;
    const stepIdentity = getStepTargetIdentity(input, target);
    const { stepLabel, stepName } = stepIdentity;
    const attemptIndex = message.attemptIndex ?? 0;
    const runIndex = message.runIndex ?? output.runIndex ?? 0;
    const attemptRowKeyBase = getAttemptRowKeyBase(
      targetKey,
      runIndex,
      attemptIndex,
      message.phase
    );
    const rowKeyBase = getRowKeyBase(attemptRowKeyBase, message);
    const emitsLeadingChrome =
      !message.isActivity || !attemptsWithLeadingChrome.has(attemptRowKeyBase);
    const emitsTrailingChrome =
      !message.isActivity ||
      lastActivityMessageIndexByAttempt.get(attemptRowKeyBase) === messageIndex;
    if (message.isActivity) attemptsWithLeadingChrome.add(attemptRowKeyBase);
    const { workspaceSnapshot, undoRecord } = getStepOutputArtifacts(
      input,
      target
    );
    const allStepOutputs = stepOutputsMap.get(targetKey) ?? [];
    // Whether *this attempt* (not this message) is the step's latest attempt.
    // A multi-activity attempt spans several messages, and the header row is
    // built from the first of them — comparing raw message indices against
    // the step's overall last message would almost always fail, since that
    // last message usually belongs to a later activity slice of this same
    // attempt (see lastAttemptRowKeyBasePerStep above).
    const isLastAttemptForStep =
      lastAttemptRowKeyBasePerStep.get(targetKey) ===
      getAttemptRowKeyBase(targetKey, runIndex, attemptIndex, undefined);
    const showsAttemptChanges = input.showChangeActions && isLastAttemptForStep;
    // A concurrently executed group shares one workspace snapshot — stored
    // against its first member — so it has exactly one undo, and that undo
    // belongs to the group header rather than to any member's CLI header. It is
    // stashed here because the header row opens the section long before the
    // rows carrying the aggregation are built (see the adoption pass below).
    const concurrentGroup = showsAttemptChanges
      ? getConcurrentGroupForStep(input, target.index)
      : undefined;
    if (concurrentGroup && target.index === concurrentGroup.startIndex) {
      const summary = getPromptChangeSummaryForTarget(
        targetKey,
        allStepOutputs,
        undoRecord,
        workspaceSnapshot
      );
      if (summary.total > 0) {
        parallelGroupUndoMeta.set(concurrentGroup.id, {
          workspacePath: output.workingDirectory ?? "",
          workspaceSnapshot,
          undoRecord,
          allStepOutputs,
          summary,
        });
      }
    }
    const promptChangeSummary =
      showsAttemptChanges && !concurrentGroup
        ? getPromptChangeSummaryForTarget(
            targetKey,
            allStepOutputs,
            undoRecord,
            workspaceSnapshot
          )
        : undefined;
    const promptUndo =
      promptChangeSummary && promptChangeSummary.total > 0
        ? {
            workspacePath: output.workingDirectory ?? "",
            workspaceSnapshot,
            undoRecord,
            allStepOutputs,
            summary: promptChangeSummary,
          }
        : undefined;

    if (emitsLeadingChrome) {
      const attemptKey = getAttemptRowKeyBase(
        targetKey,
        runIndex,
        attemptIndex,
        undefined
      );
      if (!anchorRowIndexByAttempt.has(attemptKey)) {
        anchorRowIndexByAttempt.set(attemptKey, rows.length);
      }
      rows.push({
        key: `${attemptRowKeyBase}:header`,
        rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
        target,
        output: aggregateOutput,
        stepIndex: target.index,
        isFinalStep,
        stepLabel,
        stepName,
        attemptIndex,
        runIndex,
        attemptKey:
          (attemptsByTarget.get(targetKey)?.length ?? 0) > 1
            ? attemptKey
            : undefined,
        presentAttemptKeys:
          (attemptsByTarget.get(targetKey)?.length ?? 0) > 1
            ? (attemptsByTarget.get(targetKey) ?? []).map(({ key }) => key)
            : undefined,
        sequence: message.sequence,
        promptUndo,
        narrowLayout: !showParamsLabel,
        estimateSize: 44,
      });
    }

    const scriptish = isScriptOutput(output);
    const activityFirst =
      message.isActivity && previousActivityTargetKey !== targetKey;
    // A slice that opens a new attempt or run already has a header naming the
    // step, and a step's first slice has its `cli-header`, so neither resumes.
    const resumesAfterOtherStep =
      !isFirstForTarget &&
      previousRowTargetKey !== targetKey &&
      !emitsLeadingChrome;
    const stampActivityFirst =
      message.isActivity &&
      (resumesAfterOtherStep || (isInParallelGroup(target) && activityFirst));
    if (message.isActivity) previousActivityTargetKey = targetKey;
    if (emitsLeadingChrome) {
      openedAttempts.add(
        getAttemptRowKeyBase(targetKey, runIndex, attemptIndex, undefined)
      );
    }
    // What belongs to *every* row the slice emits. `activityKey` is looked up
    // per row by the minimap and the streaming anchor.
    //
    // The `⚡ Step N` label is the opposite: it describes the slice, not each
    // row in it, so it is stamped on the opening row alone (below). Spreading
    // it from here painted it once per event — the duplicate `⚡ Step 1` above
    // both halves of a `[text, bashCommand]` batch.
    const activityMeta = message.isActivity
      ? {
          activityKey: message.activityKey,
          promptUndo,
        }
      : {};

    let activityText: string | undefined;
    if (message.isActivity) {
      const activityEvents = message.activityEvents ?? [];
      activityText = message.activityText;
      const activityOutput: CliOutputType = {
        ...output,
        structured: {
          ...output.structured,
          events: activityEvents,
          metadata: output.structured?.metadata ?? {},
        },
        isStreaming: false,
      };
      // Activity rows are already attributed to the step and intentionally do
      // not repeat the aggregate attempt header/prompt/command.
      output = activityOutput;
    }

    let emitsPromptRow = false;
    if (emitsLeadingChrome && message.prompt && !scriptish) {
      emitsPromptRow = true;
      rows.push({
        key: `${attemptRowKeyBase}:prompt`,
        rowKind: OUTPUT_ROW_KINDS.PROMPT,
        target,
        text: message.prompt,
        followsHeader: true,
        estimateSize: 36,
      });
    }

    if (emitsLeadingChrome && output.cliCommand) {
      rows.push({
        key: `${attemptRowKeyBase}:command`,
        rowKind: scriptish
          ? OUTPUT_ROW_KINDS.SCRIPT_COMMAND
          : OUTPUT_ROW_KINDS.CLI_COMMAND,
        target,
        workingDirectory: output.workingDirectory,
        command: output.cliCommand,
        sentToRunningTerminal: output.cliCommandSentToRunningTerminal,
        followsHeader: !emitsPromptRow,
        ...(scriptish ? { scriptSource: output.source } : {}),
        estimateSize: 32,
      });
    }

    if (emitsLeadingChrome && output.errorMessage) {
      rows.push({
        key: `${attemptRowKeyBase}:error`,
        rowKind: OUTPUT_ROW_KINDS.ERROR,
        target,
        timestamp: output.timestampMs
          ? new Date(output.timestampMs).toLocaleTimeString("en-US", {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hour12: false,
            })
          : undefined,
        errorMessage: output.errorMessage,
        estimateSize: 32,
      });
    }

    // Where this slice's own content begins. The leading chrome pushed above
    // (header/prompt/command/error) belongs to the *attempt*, not the slice, so
    // attribution must not land on it — the label goes above the first content
    // row and nowhere else.
    const contentRowStart = rows.length;

    const rawTextOutput = getRawTextOutput(output);
    // Tool call bodies sit in ToolCallBlock's content column, right of the ●
    // gutter. Diffs don't — they render full-bleed and keep the whole width.
    const outputFontSize = input.outputFontSize ?? DEFAULT_OUTPUT_FONT_SIZE;
    const toolCallContentWidth =
      input.outputContentWidth != null
        ? input.outputContentWidth - toolCallGutterWidth(outputFontSize)
        : undefined;
    // Must use the ⎿ line's real geometry, not the prose allowance: this budget
    // decides how much text BashOutput actually renders, so any disagreement
    // with estimateBashOutputHeight's width shows up directly as measurement
    // drift when the row is realized.
    const collapsedToolOutputMaxCharacters = getCollapsedOutputMaxChars({
      maxLines: collapsedToolOutputLineCount,
      contentWidth: toolCallContentWidth,
      outputFontSize: Math.max(10, outputFontSize - 1),
      horizontalChrome:
        OUTPUT_ROW_HORIZONTAL_PADDING + toolResultPrefixWidth(outputFontSize),
    });
    const streamingChunk = message.isActivity
      ? ""
      : getStreamingChunk(
          input,
          target,
          message.phase,
          message.runIndex,
          message.attemptIndex
        );
    const visibleEvents = getVisibleStructuredEvents(output.structured?.events);
    const hasStructuredEvents = visibleEvents.length > 0;

    if (hasStructuredEvents && output.isStreaming && streamingChunk) {
      rows.push({
        key: `${rowKeyBase}:streaming-text`,
        rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
        target,
        text: streamingChunk,
        rawTextOutput,
        animated: !isScriptOutput(output),
        timestampMs: message.timestamp,
        ...activityMeta,
        estimateSize: 120,
      });
    }

    for (const visibleEvent of visibleEvents) {
      // Skipped before the subagent label is assigned, so the label lands on
      // the group's first row that draws something.
      if (!isRenderableStructuredEvent(visibleEvent.event)) continue;
      // `showLabel` is settled over the rows that render, after filtering.
      const subagent = subagents.metadata(visibleEvent.event, targetKey);
      const rowKey = `${rowKeyBase}:event:${visibleEvent.originalIndex}`;
      // The diff key is both the collapse/expansion state key and the diff
      // row's DOM anchor id, so it needs the same per-slice uniqueness as
      // `rowKey` — see `getRowKeyBase`. Two diffs sharing it shared one
      // collapsed/expanded state, and a diff row's height is baked in from
      // that state at build time.
      const diffKeyBase = `${getOutputDiffKey(
        target,
        target.index,
        runIndex,
        attemptIndex,
        visibleEvent.originalIndex
      )}${message.isActivity && message.activityKey ? `-s${message.activityKey}` : ""}`;
      const derivedLayout = deriveStructuredEventLayout(
        visibleEvent.event,
        {
          rowKey,
          diffKeyBase,
          hideDiff: visibleEvent.hideDiff,
          workspaceSnapshot,
          collapsedToolOutputLineCount,
        },
        input
      );

      rows.push({
        key: rowKey,
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        target,
        event: visibleEvent.event,
        subagent,
        spawnGroups: subagents.spawnGroups(visibleEvent.event),
        eventIndex: visibleEvent.originalIndex,
        sequence: message.sequence,
        // A running attempt's aggregate is not what the timeline records.
        ...(!message.isActivity && output.isStreaming
          ? { localSequence: true }
          : sequenceOrigin(message)),
        rawTextOutput,
        workspaceSnapshot,
        undoRecord,
        hideDiff: visibleEvent.hideDiff,
        ...activityMeta,
        showParamsLabel,
        bashExpansion:
          visibleEvent.event.type === CLI_EVENT_TYPES.BASH_COMMAND
            ? input.bashExpansionState?.get(rowKey)
            : undefined,
        collapsedToolOutputLineCount,
        collapsedToolOutputMaxCharacters:
          visibleEvent.event.type === CLI_EVENT_TYPES.BASH_COMMAND
            ? collapsedToolOutputMaxCharacters
            : undefined,
        diffKeyBase: isDiffEventType(visibleEvent.event.type)
          ? diffKeyBase
          : undefined,
        diff: derivedLayout.diff,
        toolCall: derivedLayout.toolCall,
        estimateSize: 64,
      });
    }

    if (!hasStructuredEvents) {
      // One key for the response while it streams and once it settles. The
      // scroll anchor lock finds the user's anchor row by key, so a key swap
      // when streaming ends removed the row being read and dropped the pane
      // to the bottom; it also reset the row's measured height and its
      // script-output expansion state.
      const responseKey = `${rowKeyBase}:response`;
      if (output.isStreaming && streamingChunk) {
        if (isScriptOutput(output)) {
          pushScriptOutputRows({
            rows,
            baseKey: responseKey,
            target,
            text: streamingChunk,
            scriptSource: output.source,
            expansionState: input.scriptOutputExpansionState,
          });
        } else {
          rows.push({
            key: responseKey,
            rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
            target,
            text: streamingChunk,
            rawTextOutput,
            animated: true,
            timestampMs: message.timestamp,
            ...activityMeta,
            estimateSize: 120,
          });
        }
      } else if (
        !output.isStreaming &&
        (message.isActivity
          ? activityText
          : getStepOutputText(
              { output, scriptOutput: output.scriptOutput },
              StepOutputTextMode.TRANSCRIPT
            ))
      ) {
        const responseText = message.isActivity
          ? activityText
          : getStepOutputText(
              { output, scriptOutput: output.scriptOutput },
              StepOutputTextMode.TRANSCRIPT
            );
        if (isScriptOutput(output)) {
          pushScriptOutputRows({
            rows,
            baseKey: responseKey,
            target,
            text: output.scriptOutput
              ? getScriptOutputText(output.scriptOutput)
              : (responseText ?? ""),
            scriptSource: output.source,
            expansionState: input.scriptOutputExpansionState,
            outputCutLine: getScriptOutputCutLine(
              output.scriptOutput,
              input.cutScriptOutputKeys?.get(outputMessageIdentityKey(message))
            ),
          });
        } else {
          rows.push({
            key: responseKey,
            rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
            target,
            text: responseText ?? "",
            rawTextOutput,
            animated: false,
            timestampMs: message.timestamp,
            // Without its attempt's output, a condition's or script step's
            // text is not yet known to be a response.
            ...(mayBeScriptOutput(input, message)
              ? {}
              : {
                  sequence: message.sequence,
                  ...sequenceOrigin(message),
                }),
            ...activityMeta,
            estimateSize: 120,
          });
        }
      }
    }

    // The label lands on the slice's first content row and nowhere else, so it
    // appears once per contiguous run of a step's rows rather than once per
    // event. `outputRowActivityChrome` charges a line per flagged row, so this is
    // also what keeps the estimate matched to what actually renders.
    const sliceOpener =
      message.isActivity && stampActivityFirst && rows.length > contentRowStart
        ? rows[contentRowStart]
        : undefined;
    if (sliceOpener) {
      Object.assign(sliceOpener, getActivityAttribution(stepIdentity));
    }

    if (emitsTrailingChrome && aggregateOutput.scriptVerdict) {
      const verdictKey = `${attemptRowKeyBase}:verdict`;
      rows.push({
        key: verdictKey,
        rowKind: OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
        target,
        verdict: aggregateOutput.scriptVerdict,
        expanded: input.scriptVerdictExpansionState?.get(verdictKey) ?? false,
        scriptSource: aggregateOutput.source,
        estimateSize: 36,
      });
    }

    // Only the stats row's Copy button reads this, and only once streaming has
    // ended. Every activity slice of an attempt shares `aggregateOutput`, so
    // computing it per slice re-normalized the attempt's whole event list
    // once per slice — quadratic in a running step's size.
    const outputText =
      emitsTrailingChrome && !aggregateOutput.isStreaming
        ? getStepAssistantTextForCopy(aggregateOutput)
        : undefined;
    const hasStatsRow = isScriptOutput(aggregateOutput)
      ? !aggregateOutput.isStreaming &&
        (aggregateOutput.exitCode !== undefined ||
          aggregateOutput.elapsed !== undefined ||
          !!outputText)
      : !!aggregateOutput.tokens ||
        aggregateOutput.elapsed !== undefined ||
        !!aggregateOutput.structured?.metadata?.sessionId ||
        (!!outputText && !aggregateOutput.isStreaming);

    if (emitsTrailingChrome && hasStatsRow) {
      rows.push({
        key: `${attemptRowKeyBase}:stats`,
        rowKind: OUTPUT_ROW_KINDS.STATS,
        target,
        output: aggregateOutput,
        outputText,
        estimateSize: 24,
      });
    }

    if (rows.length > groupStartIndex) {
      for (
        let rowIndex = groupStartIndex;
        rowIndex < rows.length;
        rowIndex += 1
      ) {
        rows[rowIndex].runIndex = runIndex;
        rows[rowIndex].attemptIndex = attemptIndex;
      }
      previousRowTargetKey = targetKey;
      // The block's top padding and bottom border belong to the attempt, not to
      // each activity slice inside it: `cli-header` is always the first row and
      // `stats` the last, which is what `outputRowGroupPadding` estimates
      // against. Flagging every slice drew a rule under each interleaved
      // fragment and charged the padding to rows that never render it.
      if (emitsLeadingChrome) rows[groupStartIndex].groupStart = true;
      if (emitsTrailingChrome) rows[rows.length - 1].groupEnd = true;
    }
  }

  for (const [targetKey, { target }] of approvalsByTargetKey) {
    if (approvalRowsAddedForTargets.has(targetKey)) continue;

    const parallelGroup =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? getParallelGroupForStep(input.parallelGroups, target.index)
        : undefined;
    if (parallelGroup && !parallelGroupHeaderRows.has(parallelGroup.id)) {
      const headerRow = buildParallelGroupHeaderRow(input, parallelGroup);
      parallelGroupHeaderRows.set(parallelGroup.id, headerRow);
      rows.push(headerRow);
    }
    firstRowIndexByTarget.set(targetKey, rows.length);
    anchorRowIndexByTarget.set(targetKey, rows.length);
    rows.push({
      key: `${targetKey}:anchor`,
      rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
      target,
      estimateSize: 1,
    });
    if (target.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      rows.push({
        key: `${targetKey}:final-step-label`,
        rowKind: OUTPUT_ROW_KINDS.FINAL_STEP_LABEL,
        target,
        label: formatFinalPassLabel(target.index + 1),
        estimateSize: 24,
      });
    }
    appendHeadlessApprovalRows(target, targetKey);
  }

  // A group's undo is aggregated while its first member's rows are built, which
  // happens long after the header opens the section — so the header adopts it
  // here rather than duplicating the aggregation. It is the group's *only*
  // undo affordance: member rows deliberately carry none.
  for (const headerRow of parallelGroupHeaderRows.values()) {
    headerRow.promptUndo = parallelGroupUndoMeta.get(headerRow.groupId);
  }

  const filtered = applyOutputRowFilters(rows, input, subagents, () => {
    const kinds = new Map<string, HistoryEventKind>();
    for (const message of allMessages) {
      indexToolCallKinds(messageEvents(message), kinds);
    }
    return kinds;
  });
  if (filtered.rows !== rows) {
    for (const indexMap of [firstRowIndexByTarget, anchorRowIndexByTarget]) {
      for (const [targetKey, index] of indexMap) {
        // Anchors are never filtered, so every recorded row has a new index.
        indexMap.set(targetKey, filtered.newIndexByOldIndex[index] ?? index);
      }
    }
    for (const [attemptKey, index] of anchorRowIndexByAttempt) {
      anchorRowIndexByAttempt.set(
        attemptKey,
        filtered.newIndexByOldIndex[index] ?? index
      );
    }
  }

  return {
    // Estimate against the published copy, not the draft it was spread from:
    // `estimateOutputRowHeight` memoizes on the row object, and the virtualizer
    // only ever sees the copy. Estimating the draft would leave every published
    // row cold and cost the first `estimateSize` sweep a second full pass.
    rows: filtered.rows.map((row) => {
      const publishedRow = {
        ...row,
        // The header names the whole group, so it carries no single member's
        // identity bar.
        stepColor:
          row.rowKind === OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER
            ? undefined
            : getStepOutputColor(row.target),
      };
      publishedRow.estimateSize = estimateOutputRowHeight(
        publishedRow,
        input.outputFontSize,
        input.outputContentWidth
      );
      return publishedRow;
    }),
    presentChildOutputKeys,
    uniqueStepTargets: [...uniqueTargets.values()],
    stepOutputsMap,
    lastCliIndexPerStep,
    firstRowIndexByTarget,
    anchorRowIndexByTarget,
    anchorRowIndexByAttempt,
    attemptsByTarget,
    attemptKeyOf,
    contentRowCount: filtered.contentRowCount,
    visibleContentRowCount: filtered.visibleContentRowCount,
  };
}
