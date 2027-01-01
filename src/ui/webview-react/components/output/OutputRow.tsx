import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getHarnessModelDisplayName } from "@root/utils/ModelConstants";
import {
  formatTokenBreakdown,
  formatAttemptCostTooltip,
  formatCostLabel,
  formatContextWindowUsage,
  formatTokenCount,
  resolveTokenTotal,
  buildAttemptTokenTooltipLines,
} from "@root/utils/TokenFormatting";
import { useSettingsStore } from "@store/settingsStore";
import { sanitizeTerminalOutput } from "@root/utils/TerminalOutputSanitizer";
import { getOutputContextWindow } from "@root/utils/OutputContextWindow";
import {
  BASH_OUTPUT_EXPANSION_SECTIONS,
  HISTORY_MATCH_FIELDS,
  OUTPUT_ROW_KINDS,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  TOOL_CALL_EXPANSION_SECTIONS,
  TOOL_RESULT_STATUSES,
  USER_STEER_ATTRIBUTIONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type UserSteerAttribution,
} from "@root/types/DashboardConstants";
import {
  AskUserQuestionOutput,
  BashOutput,
  ChildRunRowView,
  OpenChildRunButton,
  SubWorkflowHeaderRowView,
  HeadlessApprovalCard,
  FileDeleteOutput,
  FileEditOutput,
  FileReadOutput,
  FileWriteOutput,
  GenericToolCallOutput,
  MarkdownText,
  McpToolCallOutput,
  ParallelGroupHeaderRowView,
  SubagentSpawnOutput,
  StatusMessage,
  WebSearchOutput,
} from ".";
import { StepHeaderLayout } from "./StepHeaderLayout";
import { OutputVisibilityButton } from "./OutputVisibilityButton";
import { SubagentStrip } from "./SubagentStrip";
import {
  DEFAULT_BASH_OUTPUT_EXPANSION_STATE,
  type BashOutputExpansionSection,
  type BashOutputExpansionState,
} from "./BashOutput";
import { ScriptVerdict } from "./ScriptVerdict";
import { FilteredRunRowView } from "./FilteredRunRowView";
import { BackgroundWorkHoldOutput } from "./BackgroundWorkHoldOutput";
import { BackgroundWorkAbandonedOutput } from "./BackgroundWorkAbandonedOutput";
import { resolveCtrlYokeToolView } from "./ctrlyoke-tools/registry";
import { CTRLYOKE_TOOL_VIEW_BODIES } from "./ctrlyoke-tools/viewComponents";
import { CtrlYokeToolHeading } from "./ctrlyoke-tools/CtrlYokeToolHeading";
import { ToolCallBlock } from "./ToolCallBlock";
import { ToolDot } from "./ToolDot";
import type { McpToolName } from "@root/utils/McpToolDefinitions";
import type {
  AskUserQuestionData,
  BackgroundWorkHoldData,
  BackgroundWorkAbandonedData,
  BashCommandData,
  CliEvent,
  CompactionData,
  FileDeleteData,
  FileEditData,
  FileReadData,
  FileWriteData,
  FollowUpResumedData,
  McpToolCallData,
  TextData,
  ThinkingBlock,
  ToolCall,
  ToolResultData,
  UserSteerData,
  WebSearchData,
} from "../../types/cliEvents";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  getHarnessDisplayName,
  getHarnessShortName,
  SCRIPT_OUTPUT_SOURCES,
} from "../../types/messages";
import {
  formatExecutionBadge,
  formatScriptConditionLabel,
  formatTime,
  getFirstWords,
  isUserStoppedMessage,
} from "@utils/outputUtils";
import { formatMcpToolLabel } from "@root/utils/formatMcpToolLabel";
import { getToolResultText } from "@root/utils/toolResultText";
import { getFileReadHeaderText } from "@root/utils/FileReadHeaderText";
import { getWebSearchLabel } from "@root/utils/WebSearchText";
import { formatThinkingLabel } from "@root/utils/ThinkingBlockFormat";
import {
  getOutputRowSearchSegments,
  highlightText,
  sliceDecorationMatches,
  OUTPUT_FIND_PROMPT_FIELD,
  OUTPUT_FIND_TOOL_CONTENT_FIELD,
  type OutputFindMatch,
  type RowFindDecoration,
} from "@utils/outputFind";
import {
  hasFileRedoInstruction,
  resolveSnapshotFileMatch,
} from "@utils/promptUndo";
import {
  isRunShown,
  topInlineFrameMode,
  workflowViewAddressKey,
} from "@utils/viewAddress";
import { formatClockDuration } from "@utils/time";
import {
  STEP_HEADING_STATES,
  describeResponseArticle,
  isAssistantMessageRow,
  type StepHeadingState,
} from "@utils/outputAccessibility";
import {
  OUTPUT_BLOCK_BASE,
  OUTPUT_STEP_LEAD_BLOCK_BASE,
  TOOL_RESULT_LINE,
  TOOL_RESULT_STANDALONE_INDENT,
  getStepIdentityBarStyle,
} from "./outputStyles";
import { ContextReference } from "./ContextReference";
import { findAtomicReferences } from "@utils/atomicReferences";
import { getCliCommandDisplayParts } from "@root/utils/outputCommandDisplay";
import { renderCommandTextWithFileLinks } from "@utils/cliCommandFileLinks";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { getTargetKey } from "@utils/outputProjection";
import {
  hydrateSnapshot,
  reportWorkspaceSnapshotContentFailure,
  useWorkspaceSnapshotContent,
} from "@hooks/useWorkspaceSnapshotContent";
import { getStepKindIconClass, STEP_KIND_ICONS } from "@utils/status";
import { getPriorContextStepCount } from "@utils/parallelGroups";
import type {
  CliHeaderRow,
  OutputRenderRow,
  ParallelGroupHeaderRow,
  StepHiddenRow,
  SubWorkflowLiveWindowRow,
  ScriptOutputRow,
  StructuredEventRow,
} from "@utils/outputRows";
import {
  statsRowShowsElapsed,
  SUBAGENT_ROW_INDENT_PX,
} from "@utils/outputRows";
import {
  getDisplayStructuredPatch,
  getSnapshotBeforeContent,
  getToolCallBody,
  isRenderableStructuredEvent,
  isScriptOutput,
} from "@utils/outputRenderUtils";
import {
  DEFAULT_TOOL_CALL_EXPANSION_STATE,
  GENERIC_TOOL_CALL_MAX_RESULT_CHARS,
  type ToolCallExpansionSection,
} from "@utils/toolCallLayout";
import {
  DEFAULT_COLLAPSED_COMMAND_MAX_CHARS,
  DEFAULT_COLLAPSED_OUTPUT_MAX_CHARS,
  DEFAULT_COLLAPSED_OUTPUT_MAX_LINES,
  buildCollapsedOutputPreview,
  formatScriptOutputTailToggleLabel,
} from "@utils/outputTruncation";
import { Icon } from "../shared/Icon";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import { OutputBookmarkOutline } from "./OutputBookmarkOutline";
import { PromptChangesButton } from "../shared/PromptChangesButton";
import { ErrorBoundary } from "../shared/ErrorBoundary";
import {
  OUTPUT_COPY_BUTTON_LABELS,
  getStepCopyLabels,
} from "@utils/outputCopyMenuLabels";

export interface OutputRowFileUndoRequest {
  path: string;
  eventIndex: number;
  event: CliEvent;
  oldContent?: string;
  newContent?: string;
  structuredPatch?: FileEditData["structuredPatch"];
}

/** Hides or shows subagents; `rowKey` is the row the click came from. */
export type SubagentHiddenChangeHandler = (
  groupKeys: readonly string[],
  hidden: boolean,
  rowKey: string
) => void;

interface StructuredEventContentProps {
  row: StructuredEventRow;
  hiddenSubagentKeys?: ReadonlySet<string>;
  onSubagentHiddenChange?: SubagentHiddenChangeHandler;
  isStickyCopy?: boolean;
  atomicContextReferences?: boolean;
  priorContextStepCount?: number;
  findDecorations?: RowFindDecoration;
  findQuery?: string;
  findCaseSensitive?: boolean;
  activeFindMatch?: OutputFindMatch | null;
  onFileUndo?: (request: OutputRowFileUndoRequest) => void;
  onDiffCollapsedChange?: (
    rowKey: string,
    diffKey: string,
    collapsed: boolean
  ) => void;
  onDiffGapExpand?: (
    rowKey: string,
    diffKey: string,
    gapIndex: number,
    nextExpandedToLine: number
  ) => void;
  onToolCallExpansionChange?: (
    rowKey: string,
    section: ToolCallExpansionSection,
    expanded: boolean
  ) => void;
  bashExpansion?: BashOutputExpansionState;
  onBashExpansionChange?: (
    rowKey: string,
    section: BashOutputExpansionSection,
    expanded: boolean
  ) => void;
}

function getLoadedSnapshotContentKey(
  viewAddressKey: string,
  target: StructuredEventRow["target"],
  path: string
): string {
  return JSON.stringify([viewAddressKey, target, path]);
}

interface OutputRowProps {
  row: OutputRenderRow;
  /** This row's resolved bookmark, if it has one. */
  bookmark?: OutputBookmark;
  /**
   * This message's place among its step's when the step has several. Two
   * numbers, not an object, so a streaming rebuild doesn't re-render the row.
   */
  responseNumber?: number;
  responseCount?: number;
  findDecorations?: RowFindDecoration;
  findQuery?: string;
  findCaseSensitive?: boolean;
  atomicContextReferences?: boolean;
  activeFindMatch?: OutputFindMatch | null;
  isExecutionActive: boolean;
  /**
   * Undo whatever the row's `promptUndo` describes. A parallel group's undo is
   * group-wide and rendered on its header row, but the action itself is the
   * same target + meta pair a CLI header carries, so both share one handler.
   */
  onPromptView?: (row: CliHeaderRow | ParallelGroupHeaderRow) => void;
  onFileUndo?: (
    row: StructuredEventRow,
    request: OutputRowFileUndoRequest
  ) => void;
  onDiffCollapsedChange?: (
    rowKey: string,
    diffKey: string,
    collapsed: boolean
  ) => void;
  onDiffGapExpand?: (
    rowKey: string,
    diffKey: string,
    gapIndex: number,
    nextExpandedToLine: number
  ) => void;
  onToolCallExpansionChange?: (
    rowKey: string,
    section: ToolCallExpansionSection,
    expanded: boolean
  ) => void;
  bashExpansion?: BashOutputExpansionState;
  onBashExpansionChange?: (
    rowKey: string,
    section: BashOutputExpansionSection,
    expanded: boolean
  ) => void;
  onScriptVerdictExpansionChange?: (rowKey: string, expanded: boolean) => void;
  onScriptOutputExpansionChange?: (
    rowKey: string,
    toggleKey: string,
    expanded: boolean
  ) => void;
  /** Shows or hides the rows a `FILTERED_RUN` stub stands for. */
  onFilteredRunToggle?: (rowKey: string) => void;
  /** The subagents the user hid, for the strip and spawn-card toggles. */
  hiddenSubagentKeys?: ReadonlySet<string>;
  /** Hide/Show on a subagent strip, stub or spawn card. */
  onSubagentHiddenChange?: SubagentHiddenChangeHandler;
  onToggleChildOutput?: (childKey: string) => void;
  hasHiddenActivity?: boolean;
  /**
   * The pinned copy of a step header above the stream. It repeats a row that
   * is also in the stream, so it carries no heading or article semantics, or
   * screen-reader heading navigation would list that step twice.
   */
  isStickyCopy?: boolean;
}

const SHELL_WORKFLOW_ID = "_shell";

const StepHiddenRowView: React.FC<{
  row: StepHiddenRow;
  hasHiddenActivity?: boolean;
}> = ({ row, hasHiddenActivity = false }) => {
  const displayedViewAddress = useUiStore(
    (state) => state.displayedViewAddress
  );
  const toggleHiddenOutputTarget = useUiStore(
    (state) => state.toggleHiddenOutputTarget
  );
  const setOutputAttemptHidden = useUiStore(
    (state) => state.setOutputAttemptHidden
  );
  const workflowKey = displayedViewAddress
    ? workflowViewAddressKey(displayedViewAddress)
    : SHELL_WORKFLOW_ID;
  const targetKey = getTargetKey(row.target);
  const { attemptKey, presentAttemptKeys } = row;
  const description = [row.stepLabel, row.stepName, row.attemptLabel]
    .filter(Boolean)
    .join(" · ");
  const showLabel = `Show output for ${description}`;
  const handleShow = useCallback(() => {
    if (attemptKey) {
      setOutputAttemptHidden(
        workflowKey,
        targetKey,
        attemptKey,
        presentAttemptKeys ?? [],
        false
      );
    } else {
      toggleHiddenOutputTarget(workflowKey, targetKey);
    }
  }, [
    attemptKey,
    presentAttemptKeys,
    setOutputAttemptHidden,
    targetKey,
    toggleHiddenOutputTarget,
    workflowKey,
  ]);

  return (
    <div className="flex min-h-10 items-center gap-2 border-y border-panel-border bg-sidebar-bg px-3 py-2 text-description-fg">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-foreground"
        aria-label={showLabel}
        onClick={handleShow}
      >
        <span className="min-w-0 truncate">{description} · hidden</span>
        <span
          data-hidden-output-activity
          className={
            hasHiddenActivity
              ? "text-output-streaming animate-pulse-streaming"
              : "invisible"
          }
          aria-hidden={!hasHiddenActivity}
        >
          ·
        </span>
      </button>
      <OutputVisibilityButton aria-label={showLabel} onClick={handleShow}>
        Show
      </OutputVisibilityButton>
    </div>
  );
};

const ActivityAttribution: React.FC<{
  row: OutputRenderRow;
  children: React.ReactNode;
}> = ({ row, children }) => {
  if (!row.activityFirst) return <>{children}</>;
  const label = row.activityLabel ?? `Step ${row.target.index + 1}`;
  return (
    <div className="relative">
      <div
        className="mb-1 flex items-center gap-1.5 text-xs text-foreground"
        aria-label={label}
      >
        <Icon
          // The step's own kind glyph, not a generic activity mark: `⚡` is the
          // hooks icon everywhere else. It carries the step identity color when
          // one resolves, and falls back to the neutral type-icon treatment the
          // steps panel uses when `ui.stepColorMode` is off.
          name={getStepKindIconClass(row.activityStepType)}
          className={row.stepColor ? "" : "text-description-fg"}
          style={row.stepColor ? { color: row.stepColor } : undefined}
        />
        <span className="font-semibold">{label}</span>
        {row.activityName && (
          <span className="truncate text-description-fg">
            · {row.activityName}
          </span>
        )}
      </div>
      {children}
    </div>
  );
};

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }

    const textArea = document.createElement("textarea");
    textArea.value = text;
    textArea.style.position = "fixed";
    textArea.style.left = "-9999px";
    document.body.appendChild(textArea);
    textArea.select();
    document.execCommand("copy");
    document.body.removeChild(textArea);
    return true;
  } catch {
    return false;
  }
}

const TextOutput: React.FC<{
  text: string;
  raw?: boolean;
  animated?: boolean;
  content?: React.ReactNode;
  className?: string;
  findQuery?: string;
  findCaseSensitive?: boolean;
  highlightActiveIndex?: number;
  findDecorations?: RowFindDecoration;
  atomicContextReferences?: boolean;
  priorContextStepCount?: number;
}> = ({
  text,
  raw = false,
  animated = false,
  content,
  className = "",
  findQuery,
  findCaseSensitive,
  highlightActiveIndex,
  findDecorations,
  atomicContextReferences = false,
  priorContextStepCount,
}) => (
  <div className={`${OUTPUT_BLOCK_BASE} border-l-transparent ${className}`}>
    {raw ? (
      <div className="whitespace-pre-wrap wrap-anywhere">{content ?? text}</div>
    ) : (
      <MarkdownText
        animated={animated}
        highlightQuery={findQuery}
        highlightCaseSensitive={findCaseSensitive}
        highlightActiveIndex={highlightActiveIndex}
        findDecorations={findDecorations}
        atomicContextReferences={atomicContextReferences}
        priorContextStepCount={priorContextStepCount}
        contextReferences
      >
        {text}
      </MarkdownText>
    )}
  </div>
);

/**
 * One slice of a script's output.
 *
 * Deliberately does not reuse `OUTPUT_BLOCK_BASE`: that class carries the
 * block's vertical padding and margin, which every slice would then repeat,
 * gapping the output every `SCRIPT_OUTPUT_LINES_PER_ROW` lines. Charging that
 * chrome only to the outer slices makes a run of them render as the single
 * uninterrupted block it represents — and matches how
 * `estimateScriptOutputHeight` splits the same allowance.
 */
const ScriptOutputSegment: React.FC<{
  row: ScriptOutputRow;
  content: React.ReactNode;
  onTailToggle?: (expanded: boolean) => void;
}> = ({ row, content, onTailToggle }) => (
  <div
    className={[
      "px-(--spacing-sm) border-l-[3px] border-l-transparent",
      "whitespace-pre-wrap wrap-anywhere font-mono",
      "text-(length:--cy-output-font-size-sm) bg-transparent",
      row.isFirstSegment ? "pt-(--spacing-sm) mt-(--spacing-sm)" : "",
      row.isLastSegment ? "pb-(--spacing-sm) mb-(--spacing-sm)" : "",
    ]
      .filter(Boolean)
      .join(" ")}
  >
    {row.outputCut && (
      <div className="font-sans text-(length:--cy-output-font-size-sm) text-description-fg">
        {SUB_WORKFLOW_DASHBOARD_LABELS.outputCut}
      </div>
    )}
    {content}
    {row.tailToggle && (
      <div>
        <button
          type="button"
          className="text-bash-expand-link no-underline text-(length:--cy-output-font-size-sm) cursor-pointer hover:underline bg-transparent border-0 p-0 font-inherit"
          onClick={(event) => {
            event.preventDefault();
            onTailToggle?.(!row.tailToggle?.expanded);
          }}
        >
          {formatScriptOutputTailToggleLabel(
            row.tailToggle.hiddenLineCount,
            row.tailToggle.expanded
          )}
        </button>
      </div>
    )}
  </div>
);

const ThinkingOutput: React.FC<{
  text: string;
  /** Full header text, from `formatThinkingLabel`. */
  label: string;
  findQuery?: string;
  findCaseSensitive?: boolean;
  highlightActiveIndex?: number;
  findDecorations?: RowFindDecoration;
  atomicContextReferences?: boolean;
  priorContextStepCount?: number;
}> = ({
  text,
  label,
  findQuery,
  findCaseSensitive,
  highlightActiveIndex,
  findDecorations,
  atomicContextReferences = false,
  priorContextStepCount,
}) => (
  <div className="my-2">
    <div
      className={`text-(length:--cy-output-font-size-xs) text-description-fg${text ? " mb-1" : ""}`}
    >
      ● {label}
    </div>
    {text && (
      <div className="text-description-fg pl-3 border-l border-panel-border">
        <MarkdownText
          highlightQuery={findQuery}
          highlightCaseSensitive={findCaseSensitive}
          highlightActiveIndex={highlightActiveIndex}
          findDecorations={findDecorations}
          atomicContextReferences={atomicContextReferences}
          priorContextStepCount={priorContextStepCount}
          contextReferences
        >
          {text}
        </MarkdownText>
      </div>
    )}
  </div>
);

const UserSteerOutput: React.FC<{
  text: string;
  attribution?: UserSteerAttribution;
  findQuery?: string;
  findCaseSensitive?: boolean;
  highlightActiveIndex?: number;
  findDecorations?: RowFindDecoration;
  atomicContextReferences?: boolean;
  priorContextStepCount?: number;
}> = ({
  text,
  attribution,
  findQuery,
  findCaseSensitive,
  highlightActiveIndex,
  findDecorations,
  atomicContextReferences = false,
  priorContextStepCount,
}) => {
  const isSystem = attribution === USER_STEER_ATTRIBUTIONS.SYSTEM;
  return (
    <div className="my-2">
      <div
        className={`text-(length:--cy-output-font-size-xs) mb-1 ${
          isSystem ? "text-description-fg" : "text-indicator-info"
        }`}
      >
        {isSystem ? "● System message" : "● User message"}
      </div>
      <div
        className={`pl-3 border-l whitespace-pre-wrap wrap-anywhere ${
          isSystem
            ? "text-description-fg border-panel-border"
            : "text-editor-fg border-indicator-info/50"
        }`}
      >
        <MarkdownText
          highlightQuery={findQuery}
          highlightCaseSensitive={findCaseSensitive}
          highlightActiveIndex={highlightActiveIndex}
          findDecorations={findDecorations}
          atomicContextReferences={atomicContextReferences}
          priorContextStepCount={priorContextStepCount}
          contextReferences
        >
          {text}
        </MarkdownText>
      </div>
    </div>
  );
};

const ToolResultOutput: React.FC<{
  result: { success: boolean; output?: string; error?: string };
  content?: React.ReactNode;
}> = ({ result, content }) => {
  let contentText: string;

  if (!result.success && result.error) {
    contentText = result.error.substring(0, 200);
  } else if (result.output) {
    contentText = result.output.substring(0, 100);
  } else {
    contentText = result.success ? "Success" : "Failed";
  }

  return (
    <div
      className={`${result.success ? TOOL_RESULT_LINE : "text-indicator-error text-(length:--cy-output-font-size-sm)"} ${TOOL_RESULT_STANDALONE_INDENT} flex items-start gap-1`}
    >
      <span className="shrink-0">⎿</span>
      <span className="whitespace-pre-wrap min-w-0 wrap-anywhere">
        {content ?? contentText}
      </span>
    </div>
  );
};

// True when the active find match for a field falls outside the visible
// (collapsed) portion of its text — i.e. it's hidden behind a "[show more]"
// toggle and needs that section auto-expanded to be revealed.
function isActiveMatchHidden(
  text: string,
  matches: RowFindDecoration["matches"],
  expanded: boolean,
  maxLines: number,
  maxChars: number
): boolean {
  if (expanded || !text) return false;
  const active = matches.find((match) => match.active);
  if (!active) return false;
  const preview = buildCollapsedOutputPreview(text, {
    expanded: false,
    maxLines,
    maxChars,
  });
  return active.end > preview.visibleText.length;
}

const StructuredEventContent = memo<StructuredEventContentProps>(
  ({
    row,
    atomicContextReferences = false,
    priorContextStepCount,
    findDecorations,
    findQuery,
    findCaseSensitive,
    activeFindMatch,
    onFileUndo,
    onDiffCollapsedChange,
    onDiffGapExpand,
    onToolCallExpansionChange,
    bashExpansion,
    onBashExpansionChange,
    hiddenSubagentKeys,
    onSubagentHiddenChange,
    isStickyCopy,
  }) => {
    const appliedViewAddress = useUiStore((state) => state.appliedViewAddress);
    const inlineFrameMode = useUiStore((state) => topInlineFrameMode(state));
    const requestSnapshotContent = useWorkspaceSnapshotContent();
    const [loadedSnapshotContent, setLoadedSnapshotContent] = useState<
      Record<string, string>
    >({});
    const searchSegments = getOutputRowSearchSegments(row);
    const getFieldMatches = (field: string, occurrence = 0) => {
      const segment = searchSegments.filter((entry) => entry.field === field)[
        occurrence
      ];
      return segment
        ? sliceDecorationMatches(findDecorations, segment.start, segment.end)
        : [];
    };
    const getActiveMatchIndex = (field: string, occurrence = 0) => {
      const matches = getFieldMatches(field, occurrence);
      const activeIndex = matches.findIndex((match) => match.active);
      return activeIndex;
    };
    const {
      event,
      rawTextOutput,
      eventIndex,
      hideDiff,
      workspaceSnapshot,
      diff,
    } = row;
    const [isDiffExpanded, setIsDiffExpanded] = useState(
      diff?.isCollapsed === false
    );
    // A run-mode inline frame reads its child run's snapshots (the host
    // resolves the run from the client's own view).
    const runShown = isRunShown(appliedViewAddress, inlineFrameMode);
    const appliedRunAddressKey =
      appliedViewAddress && runShown
        ? workflowViewAddressKey(appliedViewAddress)
        : null;
    const effectiveWorkspaceSnapshot = useMemo(() => {
      if (
        Object.keys(loadedSnapshotContent).length === 0 ||
        !workspaceSnapshot ||
        !appliedRunAddressKey
      ) {
        return workspaceSnapshot;
      }
      return {
        ...workspaceSnapshot,
        changedFiles: workspaceSnapshot.changedFiles.map((change) =>
          loadedSnapshotContent[
            getLoadedSnapshotContentKey(
              appliedRunAddressKey,
              row.target,
              change.path
            )
          ] !== undefined
            ? {
                ...change,
                beforeContent:
                  loadedSnapshotContent[
                    getLoadedSnapshotContentKey(
                      appliedRunAddressKey,
                      row.target,
                      change.path
                    )
                  ],
              }
            : change
        ),
      };
    }, [
      appliedRunAddressKey,
      loadedSnapshotContent,
      row.target,
      workspaceSnapshot,
    ]);

    const changedPath =
      event.type === CLI_EVENT_TYPES.FILE_EDIT ||
      event.type === CLI_EVENT_TYPES.FILE_WRITE
        ? (event.data as FileEditData | FileWriteData).path
        : undefined;
    const matchedChange =
      changedPath && workspaceSnapshot
        ? resolveSnapshotFileMatch(workspaceSnapshot.changedFiles, changedPath)
        : undefined;
    useEffect(() => {
      setIsDiffExpanded(diff?.isCollapsed === false);
    }, [diff?.isCollapsed]);
    useEffect(() => {
      if (
        !isDiffExpanded ||
        !matchedChange?.contentAvailableOnDemand ||
        !appliedViewAddress ||
        !runShown
      ) {
        return;
      }
      const target =
        row.target.kind === FINAL_STEP_PHASES.FINAL_STEP
          ? { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: row.target.index }
          : { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: row.target.index };
      const rootRun =
        appliedViewAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
          ? appliedViewAddress.base
          : appliedViewAddress;
      // A run is only shown from a run base; a draft has no snapshots to read.
      if (rootRun.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return;
      const address = {
        workflowKey: rootRun.workflowKey,
        runRef: rootRun.runRef,
      };
      void hydrateSnapshot(
        requestSnapshotContent,
        address,
        target,
        workspaceSnapshot
      )
        .then((snapshot) => {
          if (!snapshot) return;
          setLoadedSnapshotContent((current) => {
            const next = { ...current };
            for (const change of snapshot.changedFiles) {
              if (change.beforeContent !== undefined) {
                next[
                  getLoadedSnapshotContentKey(
                    workflowViewAddressKey(appliedViewAddress),
                    row.target,
                    change.path
                  )
                ] = change.beforeContent;
              }
            }
            return next;
          });
        })
        .catch(() => reportWorkspaceSnapshotContentFailure());
    }, [
      appliedViewAddress,
      isDiffExpanded,
      matchedChange?.contentAvailableOnDemand,
      requestSnapshotContent,
      row.target,
      runShown,
      workspaceSnapshot,
    ]);

    const isActiveRow = activeFindMatch?.rowKey === row.key;
    const collapsedToolOutputLineCount =
      row.collapsedToolOutputLineCount ?? DEFAULT_COLLAPSED_OUTPUT_MAX_LINES;

    let pendingBashExpand: BashOutputExpansionSection | null = null;
    if (isActiveRow && event.type === CLI_EVENT_TYPES.BASH_COMMAND) {
      const data = event.data as BashCommandData;
      const expansion = bashExpansion ?? DEFAULT_BASH_OUTPUT_EXPANSION_STATE;
      const renderedCommand =
        sanitizeTerminalOutput(data.command ?? "")
          .trim()
          .replace(/\s*\n+\s*/g, " ") || "command unavailable";
      if (
        activeFindMatch?.field === HISTORY_MATCH_FIELDS.COMMAND &&
        isActiveMatchHidden(
          renderedCommand,
          getFieldMatches(HISTORY_MATCH_FIELDS.COMMAND),
          expansion.commandExpanded,
          1,
          DEFAULT_COLLAPSED_COMMAND_MAX_CHARS
        )
      ) {
        pendingBashExpand = BASH_OUTPUT_EXPANSION_SECTIONS.COMMAND;
      } else if (
        activeFindMatch?.field === HISTORY_MATCH_FIELDS.RESPONSE &&
        isActiveMatchHidden(
          data.output ?? "",
          getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE),
          expansion.outputExpanded,
          collapsedToolOutputLineCount,
          row.collapsedToolOutputMaxCharacters ??
            DEFAULT_COLLAPSED_OUTPUT_MAX_CHARS
        )
      ) {
        pendingBashExpand = BASH_OUTPUT_EXPANSION_SECTIONS.OUTPUT;
      } else if (
        activeFindMatch?.field === HISTORY_MATCH_FIELDS.ERROR &&
        isActiveMatchHidden(
          data.error ?? "",
          getFieldMatches(HISTORY_MATCH_FIELDS.ERROR),
          expansion.errorExpanded,
          collapsedToolOutputLineCount,
          row.collapsedToolOutputMaxCharacters ??
            DEFAULT_COLLAPSED_OUTPUT_MAX_CHARS
        )
      ) {
        pendingBashExpand = BASH_OUTPUT_EXPANSION_SECTIONS.ERROR;
      }
    }

    let pendingToolCallExpand: ToolCallExpansionSection | null = null;
    const toolCallBody = isActiveRow ? getToolCallBody(event) : undefined;
    if (toolCallBody) {
      const toolContentIsError =
        !toolCallBody.result?.success &&
        typeof toolCallBody.result?.error === "string";
      const expansion =
        row.toolCall?.expansion ?? DEFAULT_TOOL_CALL_EXPANSION_STATE;
      const sectionExpanded = toolContentIsError
        ? expansion.errorExpanded
        : expansion.outputExpanded;
      const isSubagentSpawn =
        event.type === CLI_EVENT_TYPES.TOOL_CALL &&
        !!(event.data as ToolCall).subagentSpawn;
      if (isSubagentSpawn) {
        // The spawn card's prompt and response are fully absent from the DOM
        // while collapsed, so any active match in them opens the section.
        if (
          activeFindMatch?.field === OUTPUT_FIND_PROMPT_FIELD &&
          !expansion.subagentPromptExpanded &&
          getFieldMatches(OUTPUT_FIND_PROMPT_FIELD).some(
            (match) => match.active
          )
        ) {
          pendingToolCallExpand = TOOL_CALL_EXPANSION_SECTIONS.SUBAGENT_PROMPT;
        } else if (
          activeFindMatch?.field === OUTPUT_FIND_TOOL_CONTENT_FIELD &&
          !sectionExpanded &&
          getFieldMatches("toolContent").some((match) => match.active)
        ) {
          pendingToolCallExpand = toolContentIsError
            ? TOOL_CALL_EXPANSION_SECTIONS.ERROR
            : TOOL_CALL_EXPANSION_SECTIONS.OUTPUT;
        }
      }
      // Params are fully absent from the DOM while collapsed (not merely
      // truncated), so any active match there means the toggle must open.
      else if (
        activeFindMatch?.field === "params" &&
        !expansion.paramsExpanded &&
        getFieldMatches("params").some((match) => match.active)
      ) {
        pendingToolCallExpand = TOOL_CALL_EXPANSION_SECTIONS.PARAMS;
      } else if (
        activeFindMatch?.field === OUTPUT_FIND_TOOL_CONTENT_FIELD &&
        isActiveMatchHidden(
          getToolResultText(toolCallBody.result),
          getFieldMatches("toolContent"),
          sectionExpanded,
          collapsedToolOutputLineCount,
          row.toolCall?.renderPlan.maxResultChars ??
            GENERIC_TOOL_CALL_MAX_RESULT_CHARS
        )
      ) {
        pendingToolCallExpand = toolContentIsError
          ? TOOL_CALL_EXPANSION_SECTIONS.ERROR
          : TOOL_CALL_EXPANSION_SECTIONS.OUTPUT;
      }
    }

    useEffect(() => {
      if (pendingBashExpand) {
        onBashExpansionChange?.(row.key, pendingBashExpand, true);
      }
    }, [pendingBashExpand, row.key, onBashExpansionChange]);

    useEffect(() => {
      if (pendingToolCallExpand) {
        onToolCallExpansionChange?.(row.key, pendingToolCallExpand, true);
      }
    }, [pendingToolCallExpand, row.key, onToolCallExpansionChange]);

    if (!isRenderableStructuredEvent(event)) return null;

    switch (event.type) {
      case CLI_EVENT_TYPES.TEXT: {
        const data = event.data as TextData;
        return (
          <TextOutput
            text={data.text}
            raw={rawTextOutput}
            content={
              rawTextOutput
                ? highlightText(
                    data.text,
                    getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE)
                  )
                : undefined
            }
            findQuery={rawTextOutput ? undefined : findQuery}
            findCaseSensitive={findCaseSensitive}
            highlightActiveIndex={getActiveMatchIndex(
              HISTORY_MATCH_FIELDS.RESPONSE
            )}
            findDecorations={{
              matches: getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE),
            }}
            atomicContextReferences={atomicContextReferences}
            priorContextStepCount={priorContextStepCount}
          />
        );
      }
      case CLI_EVENT_TYPES.THINKING: {
        const data = event.data as ThinkingBlock;
        return (
          <ThinkingOutput
            text={data.text}
            label={formatThinkingLabel(data)}
            findQuery={findQuery}
            findCaseSensitive={findCaseSensitive}
            highlightActiveIndex={getActiveMatchIndex(
              HISTORY_MATCH_FIELDS.RESPONSE
            )}
            findDecorations={{
              matches: getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE),
            }}
            atomicContextReferences={atomicContextReferences}
            priorContextStepCount={priorContextStepCount}
          />
        );
      }
      case CLI_EVENT_TYPES.TERMINAL_OUTPUT: {
        const data = event.data as { text: string; reason: string };
        return (
          <div className="rounded border border-panel-border bg-input-bg px-3 py-2 font-mono text-xs">
            <div className="mb-1 text-description-fg">
              Terminal output · {data.reason}
            </div>
            <pre className="whitespace-pre-wrap wrap-break-word">
              {data.text}
            </pre>
          </div>
        );
      }
      case CLI_EVENT_TYPES.USER_STEER: {
        const data = event.data as UserSteerData;
        return (
          <UserSteerOutput
            text={data.text}
            attribution={data.attribution}
            findQuery={findQuery}
            findCaseSensitive={findCaseSensitive}
            highlightActiveIndex={getActiveMatchIndex(
              HISTORY_MATCH_FIELDS.RESPONSE
            )}
            findDecorations={{
              matches: getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE),
            }}
            atomicContextReferences={atomicContextReferences}
            priorContextStepCount={priorContextStepCount}
          />
        );
      }
      case CLI_EVENT_TYPES.BASH_COMMAND: {
        const data = event.data as BashCommandData;
        return (
          <BashOutput
            command={data.command}
            output={data.output}
            error={data.error}
            commandFindMatches={getFieldMatches(HISTORY_MATCH_FIELDS.COMMAND)}
            outputFindMatches={getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE)}
            errorFindMatches={getFieldMatches(HISTORY_MATCH_FIELDS.ERROR)}
            exitCode={data.exitCode}
            status={data.status}
            maxLines={row.collapsedToolOutputLineCount}
            maxCharacters={row.collapsedToolOutputMaxCharacters}
            showLabel={row.showParamsLabel}
            expansion={bashExpansion}
            onExpansionChange={(section, expanded) =>
              onBashExpansionChange?.(row.key, section, expanded)
            }
          />
        );
      }
      case CLI_EVENT_TYPES.FILE_EDIT: {
        const data = event.data as FileEditData;
        const displayStructuredPatch = getDisplayStructuredPatch(
          data.path,
          data.structuredPatch,
          effectiveWorkspaceSnapshot
        );
        const activeDiffMatch = getFieldMatches("diff").find(
          (match) => match.active
        );
        const displayOldContent = displayStructuredPatch
          ? getSnapshotBeforeContent(data.path, effectiveWorkspaceSnapshot)
          : (data.oldContent ??
            getSnapshotBeforeContent(data.path, effectiveWorkspaceSnapshot));
        const handleUndo =
          onFileUndo == null
            ? undefined
            : () =>
                onFileUndo({
                  path: data.path,
                  eventIndex,
                  event,
                  oldContent: displayOldContent,
                  newContent: data.newContent,
                  structuredPatch: displayStructuredPatch,
                });
        return (
          <FileEditOutput
            path={data.path}
            pathContent={highlightText(data.path, getFieldMatches("filePath"))}
            atomicContextReferences={atomicContextReferences}
            filePathFindMatches={getFieldMatches("filePath")}
            status={data.status}
            oldContent={displayOldContent}
            newContent={data.newContent}
            structuredPatch={displayStructuredPatch}
            error={data.error}
            findQuery={findQuery}
            findCaseSensitive={findCaseSensitive}
            activeMatchRange={
              activeDiffMatch
                ? { start: activeDiffMatch.start, end: activeDiffMatch.end }
                : null
            }
            onUndoFile={handleUndo}
            undoDisabledReason={row.undoReadOnlyReason}
            fileUndoMode={
              hasFileRedoInstruction(row.undoRecord, data.path)
                ? "redo"
                : "undo"
            }
            hideDiff={hideDiff}
            collapsed={diff?.isCollapsed}
            expandedGaps={diff?.expandedGaps}
            viewType={diff?.renderPlan.viewType}
            onCollapsedChange={
              diff
                ? (collapsed) => {
                    setIsDiffExpanded(!collapsed);
                    onDiffCollapsedChange?.(row.key, diff.key, collapsed);
                  }
                : undefined
            }
            onExpandGap={
              diff
                ? (gapIndex, nextExpandedToLine) =>
                    onDiffGapExpand?.(
                      row.key,
                      diff.key,
                      gapIndex,
                      nextExpandedToLine
                    )
                : undefined
            }
          />
        );
      }
      case CLI_EVENT_TYPES.FILE_WRITE: {
        const data = event.data as FileWriteData;
        return (
          <FileWriteOutput
            path={data.path}
            pathContent={highlightText(data.path, getFieldMatches("filePath"))}
            atomicContextReferences={atomicContextReferences}
            filePathFindMatches={getFieldMatches("filePath")}
            status={data.status}
            content={data.content}
            error={data.error}
            onUndoFile={
              onFileUndo == null
                ? undefined
                : () =>
                    onFileUndo({
                      path: data.path,
                      eventIndex,
                      event,
                    })
            }
            undoDisabledReason={row.undoReadOnlyReason}
            fileUndoMode={
              hasFileRedoInstruction(row.undoRecord, data.path)
                ? "redo"
                : "undo"
            }
          />
        );
      }
      case CLI_EVENT_TYPES.FILE_READ: {
        const data = event.data as FileReadData;
        return (
          <FileReadOutput
            path={data.path}
            pathContent={highlightText(
              getFileReadHeaderText(data),
              getFieldMatches("filePath")
            )}
            lineStart={data.lineStart}
            lineEnd={data.lineEnd}
            atomicContextReferences={atomicContextReferences}
            filePathFindMatches={getFieldMatches("filePath")}
            status={data.status}
            error={data.error}
          />
        );
      }
      case CLI_EVENT_TYPES.FILE_DELETE: {
        const data = event.data as FileDeleteData;
        return (
          <FileDeleteOutput
            path={data.path}
            pathContent={highlightText(data.path, getFieldMatches("filePath"))}
            atomicContextReferences={atomicContextReferences}
            filePathFindMatches={getFieldMatches("filePath")}
            success={data.success}
            error={data.error}
            onUndoFile={
              onFileUndo == null
                ? undefined
                : () =>
                    onFileUndo({
                      path: data.path,
                      eventIndex,
                      event,
                    })
            }
            undoDisabledReason={row.undoReadOnlyReason}
            fileUndoMode={
              hasFileRedoInstruction(row.undoRecord, data.path)
                ? "redo"
                : "undo"
            }
          />
        );
      }
      case CLI_EVENT_TYPES.MCP_TOOL_CALL: {
        const data = event.data as McpToolCallData;
        const customView = resolveCtrlYokeToolView(data);
        const Body = CTRLYOKE_TOOL_VIEW_BODIES[data.tool as McpToolName];
        if (customView && Body && row.toolCall) {
          return (
            <ToolCallBlock
              dot={
                <ToolDot
                  status={
                    data.result?.success
                      ? TOOL_RESULT_STATUSES.SUCCESS
                      : TOOL_RESULT_STATUSES.ERROR
                  }
                />
              }
              header={
                <CtrlYokeToolHeading
                  server={data.server}
                  tool={data.tool}
                  summary={customView.summary}
                  warning={customView.warning}
                  findMatches={getFieldMatches("toolLabel")}
                />
              }
            >
              <Body
                params={customView.params}
                result={customView.result}
                data={data}
                paramsFindMatches={getFieldMatches("params")}
                outputFindMatches={getFieldMatches("toolContent", 0)}
                bodyFindMatches={getFieldMatches("toolBody", 0)}
                bodyFindDecorations={customView.searchText.map((_, index) => ({
                  matches: getFieldMatches("toolBody", index),
                }))}
                findQuery={findQuery}
                findCaseSensitive={findCaseSensitive}
                errorFindMatches={getFieldMatches("toolContent", 0)}
                expansion={row.toolCall.expansion}
                onExpansionChange={(section, expanded) =>
                  onToolCallExpansionChange?.(row.key, section, expanded)
                }
                findDecorations={{
                  matches: getFieldMatches("toolBody", 0),
                }}
              />
            </ToolCallBlock>
          );
        }
        const toolContentMatches = getFieldMatches("toolContent");
        const toolContentIsError =
          !data.result?.success && typeof data.result?.error === "string";
        return (
          <McpToolCallOutput
            server={data.server}
            tool={data.tool}
            parameters={data.parameters}
            result={data.result}
            paramsFindMatches={getFieldMatches("params")}
            outputFindMatches={
              toolContentIsError ? undefined : toolContentMatches
            }
            errorFindMatches={
              toolContentIsError ? toolContentMatches : undefined
            }
            showLabel={row.showParamsLabel}
            labelContent={highlightText(
              formatMcpToolLabel(data.server, data.tool),
              getFieldMatches("toolLabel")
            )}
            expansion={row.toolCall?.expansion}
            renderPlan={row.toolCall?.renderPlan}
            onExpansionChange={(section, expanded) =>
              onToolCallExpansionChange?.(row.key, section, expanded)
            }
          />
        );
      }
      case CLI_EVENT_TYPES.WEB_SEARCH: {
        const data = event.data as WebSearchData;
        // Same output/error split as the find segments; see TOOL_CALL below.
        const toolContentMatches = getFieldMatches("toolContent");
        const result = getToolCallBody(event)?.result;
        const toolContentIsError =
          !result?.success && typeof result?.error === "string";
        return (
          <WebSearchOutput
            data={data}
            labelContent={highlightText(
              getWebSearchLabel(data),
              getFieldMatches("toolLabel")
            )}
            outputFindMatches={
              toolContentIsError ? undefined : toolContentMatches
            }
            errorFindMatches={
              toolContentIsError ? toolContentMatches : undefined
            }
            expansion={row.toolCall?.expansion}
            renderPlan={row.toolCall?.renderPlan}
            onExpansionChange={(section, expanded) =>
              onToolCallExpansionChange?.(row.key, section, expanded)
            }
          />
        );
      }
      case CLI_EVENT_TYPES.TOOL_CALL: {
        const data = event.data as ToolCall;
        if (data.subagentSpawn) {
          return (
            <SubagentSpawnOutput
              name={data.name}
              spawn={data.subagentSpawn}
              result={data.result}
              descriptionFindMatches={getFieldMatches("header")}
              statusFindMatches={getFieldMatches("status")}
              promptFindMatches={getFieldMatches(OUTPUT_FIND_PROMPT_FIELD)}
              resultFindMatches={getFieldMatches(
                OUTPUT_FIND_TOOL_CONTENT_FIELD
              )}
              expansion={row.toolCall?.expansion}
              onExpansionChange={(section, expanded) =>
                onToolCallExpansionChange?.(row.key, section, expanded)
              }
              groups={row.spawnGroups}
              hiddenSubagentKeys={hiddenSubagentKeys}
              onSubagentHiddenChange={
                onSubagentHiddenChange
                  ? (groupKeys, hidden) =>
                      onSubagentHiddenChange(groupKeys, hidden, row.key)
                  : undefined
              }
              isStickyCopy={isStickyCopy}
            />
          );
        }
        // getOutputRowSearchSegments derives "toolContent" from
        // getToolResultText, which prefers result.error over result.output —
        // mirror that branching so highlights land on whichever text the
        // match offsets were actually computed against.
        const toolContentMatches = getFieldMatches("toolContent");
        const toolContentIsError =
          !data.result?.success && typeof data.result?.error === "string";
        return (
          <GenericToolCallOutput
            name={data.name}
            parameters={data.parameters}
            result={data.result}
            showLabel={row.showParamsLabel}
            nameFindMatches={getFieldMatches("toolLabel")}
            paramsFindMatches={getFieldMatches("params")}
            outputFindMatches={
              toolContentIsError ? undefined : toolContentMatches
            }
            errorFindMatches={
              toolContentIsError ? toolContentMatches : undefined
            }
            expansion={row.toolCall?.expansion}
            renderPlan={row.toolCall?.renderPlan}
            onExpansionChange={(section, expanded) =>
              onToolCallExpansionChange?.(row.key, section, expanded)
            }
          />
        );
      }
      case CLI_EVENT_TYPES.TOOL_RESULT: {
        const data = event.data as ToolResultData;
        return (
          <ToolResultOutput
            result={data.result}
            content={highlightText(
              !data.result.success && data.result.error
                ? data.result.error
                : data.result.output ||
                    (data.result.success ? "Success" : "Failed"),
              getFieldMatches("toolContent")
            )}
          />
        );
      }
      case CLI_EVENT_TYPES.ASK_USER_QUESTION: {
        const data = event.data as AskUserQuestionData;
        return (
          <AskUserQuestionOutput
            data={data}
            findDecorations={findDecorations}
          />
        );
      }
      case CLI_EVENT_TYPES.COMPACTION: {
        const data = event.data as CompactionData;
        const trigger = data.trigger;
        const tokenInfo =
          data.preTokens != null && data.postTokens != null
            ? ` — ${data.preTokens.toLocaleString()} → ${data.postTokens.toLocaleString()} tokens`
            : data.preTokens != null
              ? ` — ${data.preTokens.toLocaleString()} tokens compacted`
              : "";
        return (
          <div className="my-3 flex items-center gap-2 text-description-fg text-(length:--cy-output-font-size-sm)">
            <div className="flex-1 h-px bg-panel-border" />
            <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-sm border border-panel-border bg-editor-bg whitespace-nowrap">
              <Icon name="fold" />
              <span>
                Conversation compacted ({trigger}){tokenInfo}
              </span>
            </span>
            <div className="flex-1 h-px bg-panel-border" />
          </div>
        );
      }
      case CLI_EVENT_TYPES.FOLLOW_UP_RESUMED: {
        const data = event.data as FollowUpResumedData;
        const resumedAtLabel = data.resumedAt ? formatTime(data.resumedAt) : "";
        return (
          <div className="my-3 flex items-center gap-2 text-description-fg text-(length:--cy-output-font-size-sm)">
            <div className="flex-1 h-px bg-panel-border" />
            <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-sm border border-panel-border bg-editor-bg whitespace-nowrap">
              <Icon name="debug-continue" />
              <span>
                Follow-up{resumedAtLabel ? ` — ${resumedAtLabel}` : ""}
              </span>
            </span>
            <div className="flex-1 h-px bg-panel-border" />
          </div>
        );
      }
      case CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD:
        return (
          <BackgroundWorkHoldOutput
            data={event.data as BackgroundWorkHoldData}
          />
        );
      case CLI_EVENT_TYPES.BACKGROUND_WORK_ABANDONED:
        return (
          <BackgroundWorkAbandonedOutput
            data={event.data as BackgroundWorkAbandonedData}
          />
        );
      default:
        return null;
    }
  }
);

StructuredEventContent.displayName = "StructuredEventContent";

// The header is always exactly one line, in the stream and in its sticky copy,
// so the pinned block never grows past one header line plus one prompt line.
// The layout itself is `StepHeaderLayout`, shared with workflow steps.
const CliHeaderRowView: React.FC<{
  row: CliHeaderRow;
  isExecutionActive: boolean;
  stepLabelContent?: React.ReactNode;
  stepNameContent?: React.ReactNode;
  onPromptView?: (row: CliHeaderRow) => void;
  isStickyCopy?: boolean;
}> = ({
  row,
  isExecutionActive,
  stepLabelContent,
  stepNameContent,
  onPromptView,
  isStickyCopy,
}) => {
  const { output } = row;
  const promptUndoSummary = row.promptUndo?.summary;
  const executionBadge = formatExecutionBadge(row.runIndex, row.attemptIndex);
  const structuredMetadata = output.structured?.metadata;
  const harnessId = structuredMetadata?.harness;
  const harnessShortName = harnessId
    ? getHarnessShortName(harnessId)
    : undefined;
  const modelId = structuredMetadata?.model;
  const modelLabel =
    harnessId && modelId
      ? getHarnessModelDisplayName(harnessId, modelId)
      : modelId;
  const headingState: StepHeadingState = output.isStreaming
    ? isExecutionActive
      ? STEP_HEADING_STATES.RUNNING
      : STEP_HEADING_STATES.STOPPED
    : output.errorMessage || (output.exitCode ?? 0) !== 0
      ? STEP_HEADING_STATES.FAILED
      : STEP_HEADING_STATES.FINISHED;
  const shared = {
    target: row.target,
    attemptKey: row.attemptKey,
    presentAttemptKeys: row.presentAttemptKeys,
    narrowLayout: row.narrowLayout,
    executionBadge,
    isLive: output.isStreaming && isExecutionActive,
    headingState,
    isStickyCopy,
  };

  if (isScriptOutput(output)) {
    const isConditionOutput =
      output.source !== SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP;
    const conditionLabel = isConditionOutput
      ? formatScriptConditionLabel(output.source, row.attemptIndex)
      : undefined;
    const icon =
      output.source === SCRIPT_OUTPUT_SOURCES.PRE_CONDITION
        ? "codicon-shield"
        : output.source === SCRIPT_OUTPUT_SOURCES.WORKTREE_SETUP
          ? "codicon-tools"
          : isConditionOutput
            ? "codicon-checklist"
            : STEP_KIND_ICONS[STEP_TYPES.SCRIPT];
    return (
      <StepHeaderLayout
        {...shared}
        icon={icon}
        label={conditionLabel ?? row.stepLabel}
        labelContent={conditionLabel ?? stepLabelContent}
        name={row.stepName?.trim() || getFirstWords(output.cliCommand, 3)}
        nameContent={stepNameContent}
      />
    );
  }

  return (
    <StepHeaderLayout
      {...shared}
      icon={STEP_KIND_ICONS[STEP_TYPES.PROMPT]}
      label={row.stepLabel}
      labelContent={stepLabelContent}
      name={row.stepName}
      nameContent={stepNameContent}
      harnessShortName={harnessShortName}
      harnessDisplayName={
        harnessId ? getHarnessDisplayName(harnessId) : undefined
      }
      modelLabel={modelLabel}
      changesButton={
        promptUndoSummary &&
        promptUndoSummary.total > 0 && (
          <PromptChangesButton
            summary={promptUndoSummary}
            compact={row.narrowLayout}
            disabled={Boolean(row.undoReadOnlyReason)}
            onClick={() => onPromptView?.(row)}
            title={row.undoReadOnlyReason ?? promptUndoSummary.title}
            ariaLabel={row.undoReadOnlyReason ?? promptUndoSummary.label}
            className="gap-1 text-link-fg hover:text-link-active-fg transition-colors"
          />
        )
      }
    />
  );
};

const StatsRowView: React.FC<{ row: OutputRenderRow }> = ({ row }) => {
  const isStatsRow = row.rowKind === OUTPUT_ROW_KINDS.STATS;
  const output = isStatsRow ? row.output : undefined;
  const outputText = isStatsRow ? row.outputText : undefined;
  const structuredMetadata = output?.structured?.metadata;
  const sessionId = structuredMetadata?.sessionId;
  const harnessId = structuredMetadata?.harness;
  const harnessName = harnessId ? getHarnessDisplayName(harnessId) : undefined;
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null);
  const [copiedResponse, setCopiedResponse] = useState(false);
  const showCostEstimates = useSettingsStore(
    (state) => state.fullGlobalSettings?.settings.ui.showCostEstimates !== false
  );

  const handleCopySessionId = useCallback(async () => {
    if (!sessionId) return;
    const didCopy = await copyTextToClipboard(sessionId);
    if (!didCopy) return;
    setCopiedSessionId(sessionId);
    window.setTimeout(() => {
      setCopiedSessionId((current) => (current === sessionId ? null : current));
    }, 1200);
  }, [sessionId]);

  const handleCopyResponse = useCallback(async () => {
    if (!outputText) return;
    const didCopy = await copyTextToClipboard(outputText);
    if (!didCopy) return;
    setCopiedResponse(true);
    window.setTimeout(() => setCopiedResponse(false), 1200);
  }, [outputText]);

  if (!output) return null;

  const parts: React.ReactNode[] = [];
  const contextWindow = getOutputContextWindow(output);
  const contextUsage = formatContextWindowUsage(contextWindow);
  const contextLabel = contextUsage ? `Context: ${contextUsage}` : undefined;
  if (output.tokens) {
    const {
      prompt,
      completion,
      cached,
      cacheCreated,
      total: reportedTotal,
      compactionCount,
      cost,
    } = output.tokens;
    const total = resolveTokenTotal(reportedTotal, prompt, completion);
    const totalLabel = formatTokenCount(total);
    const tokenBreakdown = formatTokenBreakdown({
      input: prompt,
      output: completion,
      total: reportedTotal,
      harness: harnessId,
      cached,
      cacheCreated,
    });

    const compactionLabel =
      compactionCount !== undefined && compactionCount > 0
        ? `Compacted ${compactionCount}x`
        : undefined;
    const tokenTooltip = buildAttemptTokenTooltipLines({
      contextWindow,
      harness: harnessId,
      attemptTokens: output.tokens,
      showCostEstimates,
    }).join("\n");

    if (contextLabel) {
      parts.push(
        <span key="context" title={tokenTooltip}>
          {contextLabel}
        </span>
      );
      if (totalLabel) {
        parts.push(
          <span key="total" title={tokenTooltip}>
            Total: {totalLabel}
          </span>
        );
      }
      if (showCostEstimates && cost) {
        parts.push(
          <span key="cost" title={formatAttemptCostTooltip(cost)}>
            {formatCostLabel(cost.usd)}
          </span>
        );
      }
    } else {
      if (tokenBreakdown) {
        parts.push(
          <span key="tokens" title={tokenTooltip}>
            {tokenBreakdown}
          </span>
        );
      } else if (totalLabel) {
        parts.push(
          <span key="total" title={tokenTooltip}>
            Total: {totalLabel}
          </span>
        );
      }
      if (showCostEstimates && cost) {
        parts.push(
          <span key="cost" title={formatAttemptCostTooltip(cost)}>
            {formatCostLabel(cost.usd)}
          </span>
        );
      }
    }
    if (compactionLabel) {
      parts.push(
        <span key="compacted" title={tokenTooltip}>
          {compactionLabel}
        </span>
      );
    }
  } else if (contextLabel) {
    // No usage of its own, but a follow-up turn reported the context window.
    parts.push(<span key="context">{contextLabel}</span>);
  }

  if (sessionId) {
    parts.push(
      <span key="session" className="inline-flex items-center gap-1">
        Session{harnessName ? ` (${harnessName})` : ""}: {sessionId}
        <button
          type="button"
          className="icon-btn py-0 px-1"
          onClick={handleCopySessionId}
          title="Copy session ID"
          aria-label="Copy session ID"
        >
          <Icon
            name={
              copiedSessionId === sessionId ? "codicon-check" : "codicon-copy"
            }
          />
        </button>
      </span>
    );
  }

  if (statsRowShowsElapsed(output)) {
    parts.push(
      <span key="elapsed" title="Step duration">
        {formatClockDuration(output.elapsed * 1000)}
      </span>
    );
  }

  if (
    isScriptOutput(output) &&
    !output.isStreaming &&
    output.exitCode !== undefined
  ) {
    parts.push(
      <span
        key="exit"
        className={
          output.exitCode === 0
            ? "text-indicator-success"
            : "text-indicator-error"
        }
      >
        Exit code: {output.exitCode}
        {output.exitCode === 0 ? " — Success" : " — Failed"}
      </span>
    );
  }

  if (!output.isStreaming && outputText) {
    const copyLabels = getStepCopyLabels(isScriptOutput(output));
    parts.push(
      <button
        key="copy-response"
        type="button"
        className={`inline-flex items-center align-middle gap-1 transition-colors ${
          copiedResponse
            ? "text-indicator-success"
            : "text-description-fg hover:text-foreground"
        }`}
        onClick={handleCopyResponse}
        title={copyLabels.title}
        aria-label={copyLabels.buttonAriaLabel}
      >
        <Icon name={copiedResponse ? "codicon-check" : "codicon-copy"} />
        <span>
          {copiedResponse
            ? OUTPUT_COPY_BUTTON_LABELS.COPIED
            : copyLabels.button}
        </span>
      </button>
    );
  }

  if (parts.length === 0) return null;

  return (
    <div className="mt-(--spacing-xs) text-(length:--cy-output-font-size-xs) text-(--fg-secondary)">
      {parts.map((part, index) => (
        <React.Fragment key={`stats-${index}`}>
          {index > 0 && <span aria-hidden="true"> | </span>}
          {part}
        </React.Fragment>
      ))}
    </div>
  );
};

/**
 * Renders an echoed prompt as plain, selectable text (kept verbatim so it stays
 * easy to copy) while turning ctrlyoke context references into clickable links
 * that open exactly like the prompt editor's — symbol/selection reveal their
 * range, directories reveal, files open (images open in VS Code / the workspace
 * viewer), and git refs open the commit view. Reuses findAtomicReferences +
 * ContextReference so the behavior stays single-sourced with CodeMirrorEditor
 * and with references cited in Markdown replies. Deliberately NOT Markdown: the
 * prompt uses ctrlyoke's own reference syntax, which Markdown would mangle.
 */
function getStepLeadBlockBase(followsHeader: boolean | undefined): string {
  return followsHeader ? OUTPUT_STEP_LEAD_BLOCK_BASE : OUTPUT_BLOCK_BASE;
}

const PromptReferenceText: React.FC<{
  text: string;
  matches: RowFindDecoration["matches"];
  atomicContextReferences: boolean;
  priorContextStepCount?: number;
  blockClassName: string;
}> = ({
  text,
  matches,
  atomicContextReferences,
  priorContextStepCount,
  blockClassName,
}) => {
  // Skip references inside ``` fenced blocks — they aren't expanded when the
  // prompt runs, so CodeMirror doesn't decorate them either; match that here.
  const refs = useMemo(() => findAtomicReferences(text), [text]);

  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  for (const ref of refs) {
    // References are sorted and non-overlapping; skip any that would run
    // backwards so a stray match can't corrupt the slicing.
    if (ref.from < cursor) continue;
    if (ref.from > cursor) {
      nodes.push(
        <React.Fragment key={`text-${cursor}`}>
          {highlightText(
            text.slice(cursor, ref.from),
            sliceDecorationMatches({ matches }, cursor, ref.from)
          )}
        </React.Fragment>
      );
    }
    nodes.push(
      <ContextReference
        key={`ref-${ref.from}`}
        descriptor={ref}
        text={text.slice(ref.from, ref.to)}
        matches={matches}
        atomicContextReferences={atomicContextReferences}
        stepCount={priorContextStepCount}
      />
    );
    cursor = ref.to;
  }
  if (cursor < text.length) {
    nodes.push(
      <React.Fragment key="text-tail">
        {highlightText(
          text.slice(cursor),
          sliceDecorationMatches({ matches }, cursor, text.length)
        )}
      </React.Fragment>
    );
  }

  return (
    <div
      className={`${blockClassName} border-l-output-prompt-border text-(--fg-primary)`}
    >
      {nodes}
    </div>
  );
};

/**
 * A running child's live window (`SubWorkflowLiveWindowRow`): its last events
 * as their own rows, inside a box of fixed height that shows their bottom and
 * clips their top, with no scrollbar. Inert: it is a glimpse, and the child's
 * own view is where to read or act on its output. The top fades only when
 * something is clipped there; the parent step's identity bar never does.
 */
const ChildLiveWindow: React.FC<{
  row: SubWorkflowLiveWindowRow;
  isExecutionActive: boolean;
}> = ({ row, isExecutionActive }) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  // The rows' opaque background covers the identity bar this window's own row
  // paints, so they paint the parent step's bar too. Where the mask fades
  // them, the bar behind shows through in the same color.
  const rows = useMemo(
    () => row.rows.map((inner) => ({ ...inner, stepColor: row.stepColor })),
    [row.rows, row.stepColor]
  );
  useLayoutEffect(() => {
    const frame = frameRef.current;
    const content = contentRef.current;
    if (!frame || !content) return;
    const update = () =>
      setClipped(content.scrollHeight > frame.clientHeight + 1);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={frameRef}
      inert
      data-testid="child-live-window"
      // The rows bring their own horizontal padding.
      className={[
        "-mx-(--spacing-md) flex flex-col justify-end overflow-hidden",
        clipped
          ? "mask-[linear-gradient(to_bottom,transparent,black_2rem)]"
          : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ height: row.heightPx }}
    >
      {/* Fills the frame when shorter, so the rows sit at its top; taller, it
          overflows the top, where justify-end pushes it. */}
      <div ref={contentRef} className="min-h-full shrink-0">
        {rows.map((inner) => (
          <OutputRow
            key={inner.key}
            row={inner}
            isExecutionActive={isExecutionActive}
          />
        ))}
      </div>
    </div>
  );
};

/**
 * A small uppercase caption between rows ("Final step", "Latest event"). Its
 * height is `sectionLabelRowHeight` in the row estimator.
 */
function OutputSectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center px-3 pt-2 text-(length:--cy-output-font-size-xs) uppercase tracking-wide text-description-fg">
      {children}
    </div>
  );
}

function OutputRowComponent({
  row,
  bookmark,
  findDecorations,
  findQuery,
  findCaseSensitive,
  atomicContextReferences = false,
  activeFindMatch,
  isExecutionActive,
  onPromptView,
  onFileUndo,
  onDiffCollapsedChange,
  onDiffGapExpand,
  onToolCallExpansionChange,
  bashExpansion,
  onBashExpansionChange,
  onScriptVerdictExpansionChange,
  onScriptOutputExpansionChange,
  onFilteredRunToggle,
  hiddenSubagentKeys,
  onSubagentHiddenChange,
  onToggleChildOutput,
  hasHiddenActivity,
  isStickyCopy,
  responseNumber,
  responseCount,
}: OutputRowProps) {
  const priorContextStepCount = useWorkflowStore((state) => {
    const { kind, index } = row.target;
    if (!Number.isInteger(index) || index < 0) return undefined;
    if (kind === FINAL_STEP_PHASES.QUEUE && state.steps[index]) {
      return getPriorContextStepCount(state.parallelGroups, index);
    }
    if (kind === FINAL_STEP_PHASES.FINAL_STEP && state.finalStep) {
      return state.steps.length;
    }
    return undefined;
  });
  const rowSearchSegments = getOutputRowSearchSegments(row);
  const getFieldMatches = (field: string, occurrence = 0) => {
    const segment = rowSearchSegments.filter((entry) => entry.field === field)[
      occurrence
    ];
    return segment
      ? sliceDecorationMatches(findDecorations, segment.start, segment.end)
      : [];
  };
  const isActiveRow = activeFindMatch?.rowKey === row.key;
  const visibleBookmark = isStickyCopy ? undefined : bookmark;
  let content: React.ReactNode;
  switch (row.rowKind) {
    case OUTPUT_ROW_KINDS.STEP_ANCHOR:
      content = <div className="h-px" aria-hidden="true" />;
      break;
    case OUTPUT_ROW_KINDS.HEADLESS_APPROVAL:
      content = (
        <HeadlessApprovalCard
          approval={row.approval}
          stepLabel={row.stepLabel}
          stepName={row.stepName}
        />
      );
      break;
    case OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER:
      content = <ParallelGroupHeaderRowView row={row} onView={onPromptView} />;
      break;
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER:
      content = (
        <SubWorkflowHeaderRowView
          row={row}
          stepLabelContent={highlightText(
            row.stepLabel,
            getFieldMatches("header", 0)
          )}
          stepNameContent={highlightText(
            row.stepName,
            getFieldMatches("header", 1)
          )}
          isStickyCopy={isStickyCopy}
        />
      );
      break;
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD:
      content = <ChildRunRowView row={row} />;
      break;
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL:
      content = (
        <OutputSectionLabel>
          {/* One line at any width: the row's estimated height assumes it. */}
          <span className="min-w-0 truncate">
            {row.label}
            {row.hidden && " · hidden"}
          </span>
          {onToggleChildOutput && !isStickyCopy && (
            <OutputVisibilityButton
              className="ml-2"
              aria-label={`${row.hidden ? "Show" : "Hide"} ${row.label.toLowerCase()} of ${row.childName}`}
              aria-expanded={!row.hidden}
              onClick={() => onToggleChildOutput(row.childKey)}
            >
              {row.hidden ? "Show" : "Hide"}
            </OutputVisibilityButton>
          )}
          {!isStickyCopy && (
            <OpenChildRunButton
              className="ml-2"
              child={row.child}
              childName={row.childName}
            />
          )}
        </OutputSectionLabel>
      );
      break;
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW:
      content = (
        <ChildLiveWindow row={row} isExecutionActive={isExecutionActive} />
      );
      break;
    case OUTPUT_ROW_KINDS.STEP_HIDDEN:
      content = (
        <StepHiddenRowView row={row} hasHiddenActivity={hasHiddenActivity} />
      );
      break;
    case OUTPUT_ROW_KINDS.FILTERED_RUN:
      content = (
        <FilteredRunRowView
          row={row}
          onToggleExpanded={onFilteredRunToggle}
          isStickyCopy={isStickyCopy}
          hiddenSubagentKeys={hiddenSubagentKeys}
          onSubagentHiddenChange={onSubagentHiddenChange}
        />
      );
      break;
    case OUTPUT_ROW_KINDS.FINAL_STEP_LABEL:
      content = <OutputSectionLabel>{row.label}</OutputSectionLabel>;
      break;
    case OUTPUT_ROW_KINDS.STATUS:
      content = (
        <StatusMessage
          message={highlightText(row.status.message, getFieldMatches("status"))}
          severity={row.status.severity}
          timestamp={row.status.timestamp}
          timestampMs={row.status.timestampMs}
        />
      );
      break;
    case OUTPUT_ROW_KINDS.CLI_HEADER:
      content = (
        <CliHeaderRowView
          row={row}
          isExecutionActive={isExecutionActive}
          stepLabelContent={highlightText(
            row.stepLabel,
            getFieldMatches("header", 0)
          )}
          stepNameContent={
            row.stepName
              ? highlightText(row.stepName, getFieldMatches("header", 1))
              : undefined
          }
          onPromptView={onPromptView}
          isStickyCopy={isStickyCopy}
        />
      );
      break;
    case OUTPUT_ROW_KINDS.PROMPT:
      content = (
        <PromptReferenceText
          text={row.text}
          matches={getFieldMatches(OUTPUT_FIND_PROMPT_FIELD)}
          atomicContextReferences={atomicContextReferences}
          priorContextStepCount={priorContextStepCount}
          blockClassName={getStepLeadBlockBase(row.followsHeader)}
        />
      );
      break;
    case OUTPUT_ROW_KINDS.CLI_COMMAND:
    case OUTPUT_ROW_KINDS.SCRIPT_COMMAND: {
      const borderClass =
        row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_COMMAND
          ? "border-l-output-script-border"
          : "border-l-output-command-border";
      const { header, body } = getCliCommandDisplayParts(
        row.command,
        row.workingDirectory,
        row.sentToRunningTerminal
      );
      content = (
        <div
          className={`${getStepLeadBlockBase(row.followsHeader)} ${borderClass} text-(--fg-primary) whitespace-pre-wrap wrap-anywhere`}
        >
          {header && (
            <div className="font-bold opacity-60 select-none">{header}</div>
          )}
          {renderCommandTextWithFileLinks(
            body,
            getFieldMatches(HISTORY_MATCH_FIELDS.COMMAND),
            row.workingDirectory
          )}
        </div>
      );
      break;
    }
    case OUTPUT_ROW_KINDS.ERROR: {
      const isWarning = isUserStoppedMessage(row.errorMessage);
      const borderClass = isWarning
        ? "border-l-severity-warning text-warning-fg"
        : "border-l-severity-error text-error-fg";
      const label = isWarning ? "Warning" : "Error";
      content = (
        <div className={`${OUTPUT_BLOCK_BASE} ${borderClass}`}>
          {row.timestamp && (
            <span className="opacity-70">[{row.timestamp}] </span>
          )}
          {label}:{" "}
          {highlightText(
            row.errorMessage,
            getFieldMatches(HISTORY_MATCH_FIELDS.ERROR)
          )}
        </div>
      );
      break;
    }
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE: {
      const responseMatches = getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE);
      content = (
        <TextOutput
          text={row.text}
          raw={row.rawTextOutput}
          animated={row.animated}
          content={
            row.rawTextOutput
              ? highlightText(row.text, responseMatches)
              : undefined
          }
          findQuery={row.rawTextOutput ? undefined : findQuery}
          findCaseSensitive={findCaseSensitive}
          highlightActiveIndex={responseMatches.findIndex(
            (match) => match.active
          )}
          findDecorations={{ matches: responseMatches }}
          atomicContextReferences={atomicContextReferences}
          priorContextStepCount={priorContextStepCount}
        />
      );
      break;
    }
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT: {
      const tailToggle = row.tailToggle;
      content = (
        <ScriptOutputSegment
          row={row}
          content={highlightText(
            row.text,
            getFieldMatches(HISTORY_MATCH_FIELDS.RESPONSE)
          )}
          onTailToggle={
            tailToggle
              ? (expanded) =>
                  onScriptOutputExpansionChange?.(
                    row.key,
                    tailToggle.key,
                    expanded
                  )
              : undefined
          }
        />
      );
      break;
    }
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      content = (
        <StructuredEventContent
          row={row}
          atomicContextReferences={atomicContextReferences}
          priorContextStepCount={priorContextStepCount}
          findDecorations={findDecorations}
          findQuery={findQuery}
          findCaseSensitive={findCaseSensitive}
          activeFindMatch={activeFindMatch}
          onFileUndo={
            onFileUndo && !row.isChildLatestEvent
              ? (request) => onFileUndo(row, request)
              : undefined
          }
          onDiffCollapsedChange={onDiffCollapsedChange}
          onDiffGapExpand={onDiffGapExpand}
          onToolCallExpansionChange={onToolCallExpansionChange}
          bashExpansion={bashExpansion}
          onBashExpansionChange={onBashExpansionChange}
          hiddenSubagentKeys={hiddenSubagentKeys}
          onSubagentHiddenChange={onSubagentHiddenChange}
          isStickyCopy={isStickyCopy}
        />
      );
      if (row.diff) {
        content = (
          <div id={row.diff.key} data-diff-anchor="true">
            {content}
          </div>
        );
      }
      break;
    case OUTPUT_ROW_KINDS.SCRIPT_VERDICT:
      content = (
        <ScriptVerdict
          verdict={row.verdict}
          expanded={row.expanded}
          expectedFindMatches={getFieldMatches("expected")}
          actualFindMatches={getFieldMatches("actual")}
          actionFindMatches={getFieldMatches("action")}
          onExpansionChange={(expanded) =>
            onScriptVerdictExpansionChange?.(row.key, expanded)
          }
        />
      );
      break;
    case OUTPUT_ROW_KINDS.STATS:
      content = <StatsRowView row={row} />;
      break;
  }

  // Each assistant message is an article, so browse mode can step from one
  // message to the next past the tool calls between them.
  if (isAssistantMessageRow(row) && !isStickyCopy) {
    content = (
      <div
        role="article"
        aria-label={describeResponseArticle(
          row.target,
          responseNumber !== undefined && responseCount !== undefined
            ? { position: responseNumber, count: responseCount }
            : undefined
        )}
      >
        {content}
      </div>
    );
  }

  const isCliGroupRow =
    row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER ||
    row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER ||
    row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD ||
    row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL ||
    row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW ||
    row.rowKind === OUTPUT_ROW_KINDS.PROMPT ||
    row.rowKind === OUTPUT_ROW_KINDS.CLI_COMMAND ||
    row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_COMMAND ||
    row.rowKind === OUTPUT_ROW_KINDS.ERROR ||
    row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE ||
    row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT ||
    row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
    // Stands in for CLI-group rows, so it can close the attempt's block.
    row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN ||
    row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_VERDICT ||
    row.rowKind === OUTPUT_ROW_KINDS.STATS;
  const stepColorBarStyle = row.stepColor
    ? getStepIdentityBarStyle(row.stepColor)
    : undefined;

  if (!isCliGroupRow) {
    content = <ActivityAttribution row={row} children={content} />;
    if (!isActiveRow && !row.stepColor) {
      return <>{content}</>;
    }
    // STATUS is the only non-CLI-group row kind that paints its own left
    // border (StatusMessage's severity border). Give it extra clearance so
    // that border doesn't sit flush against the identity bar; the other
    // kinds here (step-anchor, step-hidden, final-step-label,
    // parallel-group-header) have no competing border and keep the minimal
    // offset.
    const contentOffsetClass =
      row.rowKind === OUTPUT_ROW_KINDS.STATUS ? "pl-[6px]" : "pl-[3px]";
    return (
      <div
        className={[
          row.stepColor ? contentOffsetClass : "",
          isActiveRow ? "rounded-xs ring-1 ring-focus-border" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{
          ...stepColorBarStyle,
          position: visibleBookmark ? "relative" : undefined,
        }}
        data-step-color-bar={row.stepColor ? "true" : undefined}
      >
        {content}
        {visibleBookmark && (
          <OutputBookmarkOutline bookmark={visibleBookmark} />
        )}
      </div>
    );
  }

  content = <ActivityAttribution row={row} children={content} />;
  if (row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.subagent) {
    content = (
      <div
        className="pl-3 border-l border-panel-border"
        style={{
          marginLeft: `${row.subagent.depth * SUBAGENT_ROW_INDENT_PX}px`,
        }}
        role="group"
        aria-label={`Subagent ${row.subagent.label}`}
      >
        {row.subagent.showLabel && (
          <SubagentStrip
            label={row.subagent.label}
            ordinal={row.subagent.ordinal}
            hidden={!!hiddenSubagentKeys?.has(row.subagent.groupKey)}
            onHiddenChange={
              onSubagentHiddenChange
                ? (hidden) =>
                    onSubagentHiddenChange(
                      [row.subagent!.groupKey],
                      hidden,
                      row.key
                    )
                : undefined
            }
            isStickyCopy={isStickyCopy}
          />
        )}
        {content}
      </div>
    );
  }
  return (
    <div
      className={[
        // clip, not hidden: overflow-x: hidden turns the row into a scroll
        // container, which captures a sticky "Hide full output" toggle so it
        // offsets from the row instead of sticking to the pane. clip creates
        // no block formatting context, so flow-root does: without it the
        // children's vertical margins collapse out of the row, past its
        // background, and break the step identity bar into segments.
        "flow-root bg-(--bg-primary) px-(--spacing-md) overflow-x-clip",
        isActiveRow ? "rounded-xs ring-1 ring-focus-border" : "",
        row.groupStart ? "pt-(--spacing-sm)" : "",
        row.groupEnd
          ? "pb-(--spacing-sm) border-b border-(--border-color)"
          : row.rowKind === OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL
            ? "pb-(--spacing-sm) border-b border-transparent"
            : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        ...stepColorBarStyle,
        position: visibleBookmark ? "relative" : undefined,
      }}
      data-step-color-bar={row.stepColor ? "true" : undefined}
    >
      {content}
      {visibleBookmark && <OutputBookmarkOutline bookmark={visibleBookmark} />}
    </div>
  );
}

const OutputRowContent = memo(OutputRowComponent);

export const OutputRow: React.FC<OutputRowProps> = (props) => (
  <ErrorBoundary
    fallback={
      <div className="my-1 px-(--spacing-md) text-(length:--cy-output-font-size-xs) text-description-fg">
        could not render this event
      </div>
    }
  >
    <OutputRowContent {...props} />
  </ErrorBoundary>
);
OutputRow.displayName = "OutputRow";
