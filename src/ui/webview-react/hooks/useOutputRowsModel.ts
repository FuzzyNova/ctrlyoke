import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  mapOrderedHistoryEntriesToMessages,
  type OutputMessage,
} from "@utils/outputProjection";
import {
  buildOutputRows,
  getCollapsibleAttemptGroupKeys,
  messageEvents,
  type StructuredEventLayoutInput,
} from "@utils/outputRows";
import { RunViewBodyRowSwapper } from "@utils/runViewBodyRows";
import {
  collectProtectedPageIds,
  isRowInLiveStep,
  isRowUserExpanded,
} from "@utils/runViewPageEviction";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { getTargetKey } from "@utils/outputProjection";
import { measurePhase } from "@utils/performanceProfiler";
import { CLI_EVENT_TYPES } from "@/types/messages";
import type { DiffGapExpansionState } from "@utils/outputRenderUtils";
import type { HarnessColorSettings } from "@root/types/CtrlYokeSettings";
import {
  DEFAULT_TOOL_CALL_EXPANSION_STATE,
  isDefaultToolCallExpansionState,
  withToolCallSectionExpansion,
  type ToolCallExpansionSection,
  type ToolCallExpansionState,
} from "@utils/toolCallLayout";
import {
  DEFAULT_BASH_OUTPUT_EXPANSION_STATE,
  type BashOutputExpansionSection,
  type BashOutputExpansionState,
} from "@components/output/BashOutput";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import type { ParallelGroupDefinition } from "@root/types/CtrlYokeTypes";
import type {
  DiffViewType,
  HarnessId,
  StepColorMode,
} from "@root/types/DashboardConstants";
import { getOutputFilterEntry, useUiStore } from "@store/uiStore";
import { useOutputEventKindFilter } from "@hooks/useOutputEventKindFilter";
import type { CliEvent, ToolCall } from "@root/types/CliOutputTypes";
import {
  indexSubagentSpawns,
  spawnGroupKeys,
  subagentGroupKey,
} from "@root/utils/SubagentAttribution";
import { workflowViewAddressKey } from "@utils/viewAddress";
import {
  BASH_OUTPUT_EXPANSION_SECTIONS,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type {
  OrderedHistoryEntry,
  StepOutput,
  UndoRecord,
  WorkflowRunMetadata,
  WorkspaceSnapshot,
} from "@root/types/OutputHistoryTypes";
import type { HeadlessApprovalRequestMessage } from "@root/types/WebviewMessageTypes";
import {
  IMPORTED_OUTPUT_READ_ONLY_MESSAGE,
  isPreImportOutput,
} from "@root/utils/ImportedRunUndo";

interface UseOutputRowsModelInput {
  importedSequenceBoundary?: number | null;
  isViewingHistory: boolean;
  historyOutputs: {
    orderedEntries: OrderedHistoryEntry[];
    activityEntries?: import("@root/types/OutputHistoryTypes").OutputActivityEntry[];
    promptOutputs: Record<number, StepOutput>;
    finalStepOutputs?: Record<number, StepOutput>;
    runMetadata: WorkflowRunMetadata;
  } | null;
  liveOrderedEntries: OrderedHistoryEntry[];
  liveActivityEntries: import("@root/types/OutputHistoryTypes").OutputActivityEntry[];
  steps: WorkflowStep[];
  finalStep: WorkflowStep | null;
  parallelGroups?: readonly ParallelGroupDefinition[];
  activeStepIndices?: readonly number[];
  effectiveHarness: HarnessId;
  stepColorMode?: StepColorMode;
  harnessColorSettings?: HarnessColorSettings;
  streamingChunks: Record<string, string>;
  finalStepStreamingChunks: Record<string, string>;
  isExecutionActive: boolean;
  showChangeActions: boolean;
  workspaceSnapshots: Record<number, WorkspaceSnapshot>;
  finalStepWorkspaceSnapshots: Record<number, WorkspaceSnapshot>;
  undoRecords: Record<string, UndoRecord>;
  diffsCollapsed: boolean;
  diffResetVersion: number;
  outputDiffViewType: DiffViewType;
  outputFontSize: number;
  outputContentWidth: number;
  collapsedToolOutputLineCount: number;
  /** `ui.wordWrap`: whether diff rows are estimated wrapped or scrolling. */
  wordWrap: boolean;
  /** Drops the cached measured height for a row and re-measures it. */
  invalidateMeasuredRow: (rowKey: string) => void;
  /** Like invalidateMeasuredRow, but also re-anchors the viewport to the row
   *  the user just resized so expand/collapse doesn't jump the scroll position. */
  invalidateMeasuredRowForUserResize: (rowKey: string) => void;
  /** Called when the diff reset version changes — gives the owner a chance to
   *  flush row-height caches before the collapse-state change propagates. */
  onDiffViewReset: () => void;
}

/**
 * Group keys of every subagent in `messages`: each one an event is attributed
 * to, every ancestor of those (a subagent that only spawns children emits no
 * row of its own, and hiding it hides them), and every group a spawn card
 * launched (its Hide toggle works before the child has printed anything).
 */
function collectPresentSubagentKeys(
  messages: readonly OutputMessage[]
): ReadonlySet<string> {
  const events: CliEvent[] = [];
  for (const message of messages) {
    for (const event of messageEvents(message)) events.push(event);
  }
  const spawnEvents = indexSubagentSpawns(events);
  const firstGroupBySpawn = new Map<string, string>();
  const keys = new Set<string>();
  for (const event of events) {
    for (
      let attribution = event.subagent;
      attribution;
      attribution = spawnEvents.get(attribution.parentToolCallId)?.subagent
    ) {
      const key = subagentGroupKey(attribution);
      // An ancestor already added carries its own ancestors.
      if (keys.has(key)) break;
      keys.add(key);
      if (!firstGroupBySpawn.has(attribution.parentToolCallId)) {
        firstGroupBySpawn.set(attribution.parentToolCallId, key);
      }
    }
  }
  for (const [spawnId, event] of spawnEvents) {
    const spawn = (event.data as ToolCall).subagentSpawn;
    if (!spawn) continue;
    for (const key of spawnGroupKeys(
      spawnId,
      spawn,
      firstGroupBySpawn.get(spawnId)
    )) {
      keys.add(key);
    }
  }
  return keys;
}

const SHELL_WORKFLOW_ID = "_shell";
const EMPTY_STEP_INDICES: readonly number[] = [];
const EMPTY_HEADLESS_APPROVALS_BY_STEP: Record<
  number,
  HeadlessApprovalRequestMessage[]
> = {};
const EMPTY_HEADLESS_APPROVALS: HeadlessApprovalRequestMessage[] = [];

/**
 * Owns the projection from live/history entries to chronologically sorted
 * `OutputMessage[]`, the `buildOutputRows` orchestration, and the diff/tool/bash
 * expansion maps that feed it. Measurement and virtualization stay owned by the
 * caller (see OUTPUT_SECTION_REFACTOR_PLAN.md Prompt 8); this hook only calls
 * the invalidation callbacks it is given.
 */
export function useOutputRowsModel({
  importedSequenceBoundary,
  isViewingHistory,
  historyOutputs,
  liveOrderedEntries,
  liveActivityEntries,
  steps,
  finalStep,
  parallelGroups,
  activeStepIndices,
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
  invalidateMeasuredRow,
  invalidateMeasuredRowForUserResize,
  onDiffViewReset,
}: UseOutputRowsModelInput) {
  const displayedViewAddress = useUiStore(
    (state) => state.displayedViewAddress
  );
  const activeWorkflowId = useUiStore((state) => state.activeWorkflowId);
  const childRunRows = useUiStore((state) => state.childRunRows);
  const pendingHeadlessApprovalsByStep = useWorkflowStore((state) =>
    activeWorkflowId
      ? (state.headlessApprovalsByWorkflow[activeWorkflowId] ??
        EMPTY_HEADLESS_APPROVALS_BY_STEP)
      : EMPTY_HEADLESS_APPROVALS_BY_STEP
  );
  const pendingHeadlessApprovals = useMemo(() => {
    if (isViewingHistory) return EMPTY_HEADLESS_APPROVALS;
    return Object.values(pendingHeadlessApprovalsByStep).flat();
  }, [isViewingHistory, pendingHeadlessApprovalsByStep]);
  const outputFilters = useUiStore((state) => state.outputFilters);
  const hiddenOutputAddressKey = useMemo(
    () =>
      displayedViewAddress
        ? workflowViewAddressKey(displayedViewAddress)
        : SHELL_WORKFLOW_ID,
    [displayedViewAddress]
  );
  const filterEntry = getOutputFilterEntry(
    outputFilters,
    hiddenOutputAddressKey
  );
  const { hiddenEventKinds: hiddenEventKindList } = useOutputEventKindFilter();
  // The entry's arrays keep their identity until their own dimension changes,
  // so each Set rebuilds (and the rows with it) only for that change.
  const hiddenTargetKeys = useMemo(
    () => new Set(filterEntry.hiddenTargetKeys),
    [filterEntry.hiddenTargetKeys]
  );
  const hiddenEventKinds = useMemo(
    () => new Set(hiddenEventKindList),
    [hiddenEventKindList]
  );
  const hiddenSubagentKeys = useMemo(
    () => new Set(filterEntry.hiddenSubagentKeys),
    [filterEntry.hiddenSubagentKeys]
  );
  const hiddenChildOutputKeys = useMemo(
    () => new Set(filterEntry.hiddenChildOutputKeys),
    [filterEntry.hiddenChildOutputKeys]
  );
  const expandedHiddenRunKeys = useMemo(
    () => new Set(filterEntry.expandedHiddenRunKeys),
    [filterEntry.expandedHiddenRunKeys]
  );
  const subagentScope = filterEntry.subagentScope;
  const [diffCollapseState, setDiffCollapseState] = useState<
    Map<string, boolean>
  >(new Map());
  const [diffExpansionState, setDiffExpansionState] = useState<
    Map<string, DiffGapExpansionState>
  >(new Map());
  const [toolCallExpansionState, setToolCallExpansionState] = useState<
    Map<string, ToolCallExpansionState>
  >(new Map());
  const [bashExpansionState, setBashExpansionState] = useState<
    Map<string, BashOutputExpansionState>
  >(new Map());
  const [scriptVerdictExpansionState, setScriptVerdictExpansionState] =
    useState<Map<string, boolean>>(new Map());
  const [scriptOutputExpansionState, setScriptOutputExpansionState] = useState<
    Map<string, boolean>
  >(new Map());
  // Build chronologically sorted list of all messages from the single ordered entries array.
  const allMessages = useMemo((): OutputMessage[] => {
    if (isViewingHistory && historyOutputs) {
      return mapOrderedHistoryEntriesToMessages(
        historyOutputs.orderedEntries,
        historyOutputs.activityEntries
      );
    }
    return mapOrderedHistoryEntriesToMessages(
      liveOrderedEntries,
      liveActivityEntries
    );
  }, [
    isViewingHistory,
    historyOutputs,
    liveOrderedEntries,
    liveActivityEntries,
  ]);

  const presentSubagentKeys = useMemo(
    () => collectPresentSubagentKeys(allMessages),
    [allMessages]
  );

  const collapsibleAttemptGroupKeys = useMemo(
    () => getCollapsibleAttemptGroupKeys(allMessages),
    [allMessages]
  );

  // Seed the initial render from the loaded messages so the row builder does
  // not first build the entire output with every attempt group expanded and
  // then immediately rebuild after the effect below collapses those groups.
  const [collapsedAttemptGroupKeys, setCollapsedAttemptGroupKeys] = useState<
    Set<string>
  >(() => new Set(collapsibleAttemptGroupKeys));

  useEffect(() => {
    setCollapsedAttemptGroupKeys((previous) => {
      const next = new Set(
        [...previous].filter((key) => collapsibleAttemptGroupKeys.has(key))
      );
      for (const key of collapsibleAttemptGroupKeys) next.add(key);
      if (
        next.size === previous.size &&
        [...next].every((key) => previous.has(key))
      ) {
        return previous;
      }
      return next;
    });
  }, [collapsibleAttemptGroupKeys]);

  // The build inputs a structured event row's derived layout reads. Shared
  // with the body swap below so a row filled from a fetched page is laid out
  // exactly as the full build would lay it out.
  const structuredEventLayoutInput = useMemo(
    (): StructuredEventLayoutInput => ({
      diffCollapseState,
      diffExpansionState,
      toolCallExpansionState,
      defaultDiffCollapsed: diffsCollapsed,
      diffViewType: outputDiffViewType,
      outputFontSize,
      outputContentWidth,
      wordWrap,
    }),
    [
      diffCollapseState,
      diffExpansionState,
      toolCallExpansionState,
      diffsCollapsed,
      outputDiffViewType,
      outputFontSize,
      outputContentWidth,
      wordWrap,
    ]
  );

  const {
    rows: projectedRows,
    uniqueStepTargets,
    stepOutputsMap,
    lastCliIndexPerStep,
    firstRowIndexByTarget,
    anchorRowIndexByTarget,
    presentChildOutputKeys,
    contentRowCount,
    visibleContentRowCount,
  } = useMemo(
    () =>
      measurePhase(
        "buildOutputRows",
        {
          messages: allMessages.length,
          steps: steps.length,
          history: isViewingHistory,
          outputContentWidth,
          outputFontSize,
          collapsedToolOutputLineCount,
          wordWrap,
          hiddenTargets: hiddenTargetKeys.size,
          hiddenEventKinds: hiddenEventKinds.size,
        },
        () => {
          const builtRows = buildOutputRows({
            allMessages,
            childRunRows,
            steps,
            finalStep,
            parallelGroups,
            activeStepIndices,
            pendingHeadlessApprovals,
            effectiveHarness,
            stepColorMode,
            harnessColorSettings,
            streamingChunks,
            finalStepStreamingChunks,
            isExecutionActive,
            showChangeActions,
            isViewingHistory,
            historyOutputs,
            workspaceSnapshots,
            finalStepWorkspaceSnapshots,
            undoRecords,
            diffCollapseState,
            diffExpansionState,
            toolCallExpansionState,
            bashExpansionState,
            scriptVerdictExpansionState,
            scriptOutputExpansionState,
            collapsedAttemptGroupKeys,
            hiddenTargetKeys,
            hiddenChildOutputKeys,
            hiddenEventKinds,
            subagentScope,
            hiddenSubagentKeys,
            expandedHiddenRunKeys,
            defaultDiffCollapsed: diffsCollapsed,
            diffViewType: outputDiffViewType,
            outputFontSize,
            outputContentWidth,
            collapsedToolOutputLineCount,
            wordWrap,
          });
          const boundary =
            importedSequenceBoundary ??
            historyOutputs?.runMetadata.importedSequenceBoundary;
          return boundary === undefined
            ? builtRows
            : {
                ...builtRows,
                rows: builtRows.rows.map((row) =>
                  isPreImportOutput(row.sequence, boundary)
                    ? {
                        ...row,
                        undoReadOnlyReason: IMPORTED_OUTPUT_READ_ONLY_MESSAGE,
                      }
                    : row
                ),
              };
        }
      ),
    [
      allMessages,
      childRunRows,
      steps,
      finalStep,
      parallelGroups,
      activeStepIndices,
      pendingHeadlessApprovals,
      effectiveHarness,
      stepColorMode,
      harnessColorSettings,
      streamingChunks,
      finalStepStreamingChunks,
      isExecutionActive,
      showChangeActions,
      isViewingHistory,
      historyOutputs,
      importedSequenceBoundary,
      workspaceSnapshots,
      finalStepWorkspaceSnapshots,
      undoRecords,
      diffCollapseState,
      diffExpansionState,
      toolCallExpansionState,
      bashExpansionState,
      scriptVerdictExpansionState,
      scriptOutputExpansionState,
      collapsedAttemptGroupKeys,
      hiddenTargetKeys,
      hiddenChildOutputKeys,
      hiddenEventKinds,
      subagentScope,
      hiddenSubagentKeys,
      expandedHiddenRunKeys,
      diffsCollapsed,
      outputDiffViewType,
      outputFontSize,
      outputContentWidth,
      collapsedToolOutputLineCount,
      wordWrap,
    ]
  );

  // A paged run view projects stubs; fetched bodies are swapped into those
  // rows by key, once per page arrival or eviction, never by re-projecting.
  const runViewPages = useRunViewPagesStore((state) => state.pages);
  const bodyRowSwapperRef = useRef<RunViewBodyRowSwapper | null>(null);
  const rows = useMemo(() => {
    bodyRowSwapperRef.current ??= new RunViewBodyRowSwapper();
    return bodyRowSwapperRef.current.apply(
      projectedRows,
      runViewPages,
      structuredEventLayoutInput
    );
  }, [projectedRows, runViewPages, structuredEventLayoutInput]);

  // Pages the resident-budget eviction must leave alone: a row the user
  // expanded, or one written to by an executing step.
  const runViewPageRowIndices =
    bodyRowSwapperRef.current!.getRowIndicesByPage();
  const runViewProtectedPageIds = useMemo(
    () =>
      collectProtectedPageIds(rows, runViewPageRowIndices, (row) => {
        return (
          isRowUserExpanded(row, {
            toolCallExpansionState,
            bashExpansionState,
            diffExpansionState,
            diffCollapseState,
          }) ||
          (!isViewingHistory &&
            isRowInLiveStep(row, activeStepIndices ?? EMPTY_STEP_INDICES))
        );
      }),
    [
      rows,
      runViewPageRowIndices,
      toolCallExpansionState,
      bashExpansionState,
      diffExpansionState,
      diffCollapseState,
      isViewingHistory,
      activeStepIndices,
    ]
  );

  const hasDiffRows = useMemo(
    () =>
      rows.some(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
          row.diff !== undefined
      ),
    [rows]
  );

  const anyDiffCollapsed = useMemo(
    () =>
      hasDiffRows &&
      rows.some(
        (row) =>
          row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
          row.diff?.isCollapsed === true
      ),
    [hasDiffRows, rows]
  );

  // Drop expansion-state entries for rows that no longer exist. Diff collapse
  // state only stores per-diff overrides; untouched diffs use the global
  // default through buildOutputRows.
  useEffect(() => {
    const presentTargetKeys = new Set(
      uniqueStepTargets.map((target) => getTargetKey(target))
    );
    // Rows of a hidden subagent are stubbed, so its key is read from the
    // messages, not the rows.
    useUiStore
      .getState()
      .pruneHiddenOutputTargets(
        hiddenOutputAddressKey,
        presentTargetKeys,
        presentSubagentKeys,
        presentChildOutputKeys
      );

    const diffKeys = new Set(
      rows.flatMap((row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.diff
          ? [row.diff.key]
          : []
      )
    );
    const toolCallRowKeys = new Set(
      rows.flatMap((row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT && row.toolCall
          ? [row.key]
          : []
      )
    );
    const bashRowKeys = new Set(
      rows.flatMap((row) =>
        row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
        row.event.type === CLI_EVENT_TYPES.BASH_COMMAND
          ? [row.key]
          : []
      )
    );
    const scriptVerdictRowKeys = new Set(
      rows.flatMap((row) =>
        row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_VERDICT ? [row.key] : []
      )
    );
    // Keyed by the toggle, not the row: which slice carries the toggle moves
    // between the collapsed and expanded layouts.
    const scriptOutputToggleKeys = new Set(
      rows.flatMap((row) =>
        row.rowKind === OUTPUT_ROW_KINDS.SCRIPT_OUTPUT && row.tailToggle
          ? [row.tailToggle.key]
          : []
      )
    );

    setDiffCollapseState((previous) => {
      let changed = false;
      const next = new Map(previous);

      for (const key of [...next.keys()]) {
        if (!diffKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
    setDiffExpansionState((previous) => {
      let changed = false;
      const next = new Map(previous);

      for (const key of [...next.keys()]) {
        if (!diffKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
    setToolCallExpansionState((previous) => {
      let changed = false;
      const next = new Map(previous);

      for (const key of [...next.keys()]) {
        if (!toolCallRowKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
    setBashExpansionState((previous) => {
      let changed = false;
      const next = new Map(previous);

      for (const key of [...next.keys()]) {
        if (!bashRowKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
    setScriptVerdictExpansionState((previous) => {
      let changed = false;
      const next = new Map(previous);

      for (const key of [...next.keys()]) {
        if (!scriptVerdictRowKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
    setScriptOutputExpansionState((previous) => {
      let changed = false;
      const next = new Map(previous);

      for (const key of [...next.keys()]) {
        if (!scriptOutputToggleKeys.has(key)) {
          next.delete(key);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
  }, [
    diffsCollapsed,
    hiddenOutputAddressKey,
    outputFilters,
    presentChildOutputKeys,
    presentSubagentKeys,
    rows,
    uniqueStepTargets,
  ]);

  const previousDiffResetVersion = useRef(diffResetVersion);
  useEffect(() => {
    if (previousDiffResetVersion.current === diffResetVersion) {
      return;
    }
    previousDiffResetVersion.current = diffResetVersion;

    // Diff row heights change dramatically between expanded and collapsed states.
    // Stale measured heights from the previous state would misalign minimap
    // positions, so flush the cache before the collapse-state change propagates.
    onDiffViewReset();
    setDiffExpansionState((previous) =>
      previous.size === 0 ? previous : new Map()
    );

    setDiffCollapseState((previous) => {
      if (previous.size === 0) return previous;
      const next = new Map(previous);
      for (const key of next.keys()) {
        next.set(key, diffsCollapsed);
      }
      return next;
    });
  }, [diffResetVersion, diffsCollapsed, onDiffViewReset]);

  const handleDiffCollapsedChange = useCallback(
    (rowKey: string, diffKey: string, collapsed: boolean) => {
      invalidateMeasuredRow(rowKey);
      if (collapsed) {
        setDiffExpansionState((previous) => {
          if (!previous.has(diffKey)) return previous;
          const next = new Map(previous);
          next.delete(diffKey);
          return next;
        });
      }
      setDiffCollapseState((previous) => {
        const next = new Map(previous);
        next.set(diffKey, collapsed);
        return next;
      });
    },
    [invalidateMeasuredRow]
  );

  const handleDiffGapExpand = useCallback(
    (
      rowKey: string,
      diffKey: string,
      gapIndex: number,
      nextExpandedToLine: number
    ) => {
      invalidateMeasuredRow(rowKey);
      setDiffExpansionState((previous) => {
        const currentDiffState = previous.get(diffKey);
        if (currentDiffState?.get(gapIndex) === nextExpandedToLine) {
          return previous;
        }

        const next = new Map(previous);
        const nextDiffState = new Map(currentDiffState ?? []);
        nextDiffState.set(gapIndex, nextExpandedToLine);
        next.set(diffKey, nextDiffState);
        return next;
      });
    },
    [invalidateMeasuredRow]
  );

  const handleToolCallExpansionChange = useCallback(
    (rowKey: string, section: ToolCallExpansionSection, expanded: boolean) => {
      invalidateMeasuredRowForUserResize(rowKey);
      setToolCallExpansionState((previous) => {
        const currentState =
          previous.get(rowKey) ?? DEFAULT_TOOL_CALL_EXPANSION_STATE;
        const nextState = withToolCallSectionExpansion(
          currentState,
          section,
          expanded
        );
        if (nextState === currentState) {
          return previous;
        }

        const next = new Map(previous);
        if (isDefaultToolCallExpansionState(nextState)) {
          next.delete(rowKey);
        } else {
          next.set(rowKey, nextState);
        }
        return next;
      });
    },
    [invalidateMeasuredRowForUserResize]
  );

  const handleBashExpansionChange = useCallback(
    (
      rowKey: string,
      section: BashOutputExpansionSection,
      expanded: boolean
    ) => {
      invalidateMeasuredRowForUserResize(rowKey);
      setBashExpansionState((previous) => {
        const currentState =
          previous.get(rowKey) ?? DEFAULT_BASH_OUTPUT_EXPANSION_STATE;
        const nextState: BashOutputExpansionState = {
          ...currentState,
          commandExpanded:
            section === BASH_OUTPUT_EXPANSION_SECTIONS.COMMAND
              ? expanded
              : currentState.commandExpanded,
          outputExpanded:
            section === BASH_OUTPUT_EXPANSION_SECTIONS.OUTPUT
              ? expanded
              : currentState.outputExpanded,
          errorExpanded:
            section === BASH_OUTPUT_EXPANSION_SECTIONS.ERROR
              ? expanded
              : currentState.errorExpanded,
        };

        const isDefaultState =
          !nextState.commandExpanded &&
          !nextState.outputExpanded &&
          !nextState.errorExpanded;

        if (
          currentState.commandExpanded === nextState.commandExpanded &&
          currentState.outputExpanded === nextState.outputExpanded &&
          currentState.errorExpanded === nextState.errorExpanded
        ) {
          return previous;
        }

        const next = new Map(previous);
        if (isDefaultState) {
          next.delete(rowKey);
        } else {
          next.set(rowKey, nextState);
        }
        return next;
      });
    },
    [invalidateMeasuredRowForUserResize]
  );

  const handleScriptVerdictExpansionChange = useCallback(
    (rowKey: string, expanded: boolean) => {
      invalidateMeasuredRowForUserResize(rowKey);
      setScriptVerdictExpansionState((previous) => {
        if (!expanded) {
          if (!previous.has(rowKey)) return previous;
          const next = new Map(previous);
          next.delete(rowKey);
          return next;
        }
        if (previous.get(rowKey) === true) return previous;
        const next = new Map(previous);
        next.set(rowKey, true);
        return next;
      });
    },
    [invalidateMeasuredRowForUserResize]
  );

  const handleScriptOutputExpansionChange = useCallback(
    (rowKey: string, toggleKey: string, expanded: boolean) => {
      invalidateMeasuredRowForUserResize(rowKey);
      setScriptOutputExpansionState((previous) => {
        if (!expanded) {
          if (!previous.has(toggleKey)) return previous;
          const next = new Map(previous);
          next.delete(toggleKey);
          return next;
        }
        if (previous.get(toggleKey) === true) return previous;
        const next = new Map(previous);
        next.set(toggleKey, true);
        return next;
      });
    },
    [invalidateMeasuredRowForUserResize]
  );

  const handleAttemptGroupToggle = useCallback((groupKey: string) => {
    setCollapsedAttemptGroupKeys((previous) => {
      const next = new Set(previous);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  }, []);

  return {
    allMessages,
    rows,
    runViewPageRowIndices,
    runViewProtectedPageIds,
    uniqueStepTargets,
    stepOutputsMap,
    lastCliIndexPerStep,
    firstRowIndexByTarget,
    anchorRowIndexByTarget,
    contentRowCount,
    visibleContentRowCount,
    anyDiffCollapsed,
    bashExpansionState,
    handleScriptVerdictExpansionChange,
    handleScriptOutputExpansionChange,
    handleAttemptGroupToggle,
    handleDiffCollapsedChange,
    handleDiffGapExpand,
    handleToolCallExpansionChange,
    handleBashExpansionChange,
  };
}
