import { useCallback, useMemo, useState } from "react";
import type {
  MinimapDialogState,
  WorkflowDialogState,
} from "@components/layout/output-section/OutputUndoDialogs";
import type { WorkflowStepEntry } from "@components/output/UndoChangesDialog";
import type { OutputRowFileUndoRequest } from "@components/output/OutputRow";
import { generateId } from "@utils/string";
import {
  getTargetKey,
  toOutputMessageTarget,
  type OutputMessage,
} from "@utils/outputProjection";
import type { CliOutput as CliOutputType } from "@/types/cliEvents";
import {
  buildUndoDialogInputForPrompt,
  buildUndoDialogInputForSpecificEvent,
  buildStepChangeEntry,
  createPromptChangeSummary,
  summarizeWorkflowChangeEntries,
  hasFileRedoInstruction,
  sameFilePath,
  resolveSnapshotFileMatch,
} from "@utils/promptUndo";
import {
  getConcurrentGroupArtifactsForStep,
  getStepOutputArtifacts,
  type CliHeaderRow,
  type OutputRowPromptUndoMeta,
  type ParallelGroupHeaderRow,
  type StructuredEventRow,
} from "@utils/outputRows";
import type { OutputMessageTarget } from "@utils/outputProjection";
import type {
  OrderedHistoryEntry,
  StepOutput,
  UndoExecutionTarget,
  UndoRecord,
  WorkspaceSnapshot,
  WorkflowRunMetadata,
} from "@root/types/OutputHistoryTypes";
import { isPreImportOutput } from "@root/utils/ImportedRunUndo";
import { FINAL_STEP_PHASES } from "@/types/messages";
import { shownRunAddressOfView } from "@utils/inlineAddressNavigation";
import { isImportedRootRun } from "@utils/childRunChanges";
import type { RunAddress } from "@root/types/SubWorkflowTypes";
import type { ParallelGroupDefinition } from "@root/types/CtrlYokeTypes";
import { useUiStore } from "@store/uiStore";
import {
  UNDO_DIALOG_INTENTS,
  UNDO_REDO_DIRECTIONS,
} from "@root/types/DashboardConstants";
import { useWorkflowDisplayName } from "@hooks/useWorkflowDisplayName";
import {
  hydrateSnapshot,
  reportWorkspaceSnapshotContentFailure,
  useWorkspaceSnapshotContent,
} from "@hooks/useWorkspaceSnapshotContent";
import { WebviewLog } from "@utils/logger";
import {
  formatFinalPassLabel,
  formatParallelStepsLabel,
} from "@root/utils/FinalStepLabels";
import { getQueueStepLabel } from "@utils/stepLabels";
import { useWorkflowStore } from "@store/workflowStore";
import {
  collectBodyPageIds,
  fillEventBody,
  fillOutputFromPages,
  fillSnapshotPatches,
  hasStubbedBodies,
  loadBodiesFor,
} from "@utils/runViewBodies";
import {
  loadRunViewPages,
  reportRunViewBodiesFailure,
} from "@utils/runViewPageLoader";
import { RunViewPageLoadError } from "@utils/runViewPageFetcher";
import type { RunViewPages } from "@root/utils/RunViewPagedHistory";
import { getErrorMessage } from "@root/utils/ErrorUtils";
import { hydrateWorkflowStepEntries } from "@utils/hydrateWorkflowEntries";

type OutputHistoryView = {
  orderedEntries: OrderedHistoryEntry[];
  promptOutputs: Record<number, StepOutput>;
  finalStepOutputs?: Record<number, StepOutput>;
  runMetadata: WorkflowRunMetadata;
} | null;

interface UseOutputUndoActionsInput {
  importedSequenceBoundary?: number | null;
  allMessages: OutputMessage[];
  showChangeActions: boolean;
  finalStepWorkspaceSnapshots: Record<number, WorkspaceSnapshot>;
  parallelGroups?: readonly ParallelGroupDefinition[];
  historyOutputs: OutputHistoryView;
  isViewingHistory: boolean;
  lastCliIndexPerStep: Map<string, number>;
  stepOutputsMap: Map<string, CliOutputType[]>;
  undoRecords: Record<string, UndoRecord>;
  uniqueStepTargets: OutputMessage["target"][];
  workspaceSnapshots: Record<number, WorkspaceSnapshot>;
}

export interface OpenMinimapDialogInput {
  target: UndoExecutionTarget;
  snapshot?: WorkspaceSnapshot;
  intent: MinimapDialogState["intent"];
  input?: MinimapDialogState["input"];
  redoInstructions: MinimapDialogState["redoInstructions"];
  stepLabel?: string;
  stepName?: string;
  mode?: MinimapDialogState["mode"];
}

/**
 * How to read stubbed bodies when building the change entries of a paged run:
 * the candidate list needs only stub fields, but a candidate's undo
 * instruction and display bodies come from event patches and content, so the
 * entries a dialog opens with are rebuilt from filled outputs and snapshots.
 */
interface BodyFill {
  output: (output: CliOutputType) => CliOutputType;
  snapshot: (
    snapshot: WorkspaceSnapshot | undefined
  ) => WorkspaceSnapshot | undefined;
}

/** Failure feedback for a step that may load page bodies and snapshot content. */
function reportBodiesOrSnapshotFailure(error: unknown): void {
  if (error instanceof RunViewPageLoadError) {
    WebviewLog.warn(
      `[RunViewPaging] undo could not load bodies: ${getErrorMessage(error)}`
    );
    reportRunViewBodiesFailure();
    return;
  }
  reportWorkspaceSnapshotContentFailure();
}

function bodyFillFor(pages: RunViewPages): BodyFill {
  return {
    output: (output) => fillOutputFromPages(output, pages),
    snapshot: (snapshot) => fillSnapshotPatches(snapshot, pages),
  };
}

/**
 * The execution-side spelling of an output row's target. Every prompt/file undo
 * entry point needs it, so it is derived once rather than re-branched per
 * handler.
 */
function toUndoExecutionTarget(
  target: OutputMessageTarget
): UndoExecutionTarget {
  return target.kind === FINAL_STEP_PHASES.FINAL_STEP
    ? { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: target.index }
    : { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: target.index };
}

export function useOutputUndoActions({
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
}: UseOutputUndoActionsInput) {
  // Select the stored address reference itself — a selector that builds a fresh
  // object returns a new snapshot on every read, which makes zustand's
  // useSyncExternalStore re-render forever ("Maximum update depth exceeded").
  // Derive the run-only shape in a memo instead.
  const displayedViewAddress = useUiStore(
    (state) => state.displayedViewAddress
  );
  const inlineFrames = useUiStore((state) => state.inlineFrames);
  // The run whose changes are on screen: the displayed run, or the child run a
  // run-mode frame shows. Its `child` rides every undo/redo, so a child's
  // changes are restored (and recorded) against that attempt, never the root.
  const runAddress = useMemo<RunAddress | null>(
    () => shownRunAddressOfView(displayedViewAddress, inlineFrames) ?? null,
    [displayedViewAddress, inlineFrames]
  );
  // A child attempt of an imported root is read-only whole: the host cannot
  // compare the child's own sequence numbers with the root's import boundary,
  // and refuses its undo and redo, so the controls are not offered.
  const rootImported = useUiStore(
    (state) =>
      runAddress?.child !== undefined &&
      isImportedRootRun(state.runSummaries, runAddress)
  );
  const effectiveImportedBoundary =
    importedSequenceBoundary ??
    historyOutputs?.runMetadata.importedSequenceBoundary;
  const isReadOnlyImportedOutput = useCallback(
    (sequence: number | undefined) =>
      rootImported || isPreImportOutput(sequence, effectiveImportedBoundary),
    [effectiveImportedBoundary, rootImported]
  );
  const workflowDisplayName = useWorkflowDisplayName();
  const workflowSteps = useWorkflowStore((state) => state.steps);
  const requestSnapshotContent = useWorkspaceSnapshotContent();
  const [minimapDialogState, setMinimapDialogState] =
    useState<MinimapDialogState | null>(null);
  const [workflowDialogState, setWorkflowDialogState] =
    useState<WorkflowDialogState | null>(null);

  const computeWorkflowChangeData = useCallback(
    (fill?: BodyFill) => {
      const emptyWorkflowChangeData = () => ({
        entries: [] as WorkflowStepEntry[],
        summary: createPromptChangeSummary(0, 0, 0, 0),
      });
      if (!showChangeActions) return emptyWorkflowChangeData();

      try {
        const entries: WorkflowStepEntry[] = [];

        for (const msgTarget of uniqueStepTargets) {
          const key = getTargetKey(msgTarget);
          const lastCliIdx = lastCliIndexPerStep.get(key);
          if (lastCliIdx === undefined) continue;

          const lastMsg = allMessages[lastCliIdx];
          const lastOutput = lastMsg?.data as CliOutputType | undefined;
          // A streaming step counts too, so the header total grows during the
          // run; its list holds only what file-edit events have reported so far.
          if (!lastOutput) continue;
          if (isReadOnlyImportedOutput(lastMsg.sequence)) {
            continue;
          }

          const isFinalStep = msgTarget.kind === FINAL_STEP_PHASES.FINAL_STEP;
          const stepIndex = msgTarget.index;
          const concurrentGroupArtifacts = isFinalStep
            ? undefined
            : getConcurrentGroupArtifactsForStep(
                {
                  parallelGroups,
                  isViewingHistory,
                  historyOutputs,
                  workspaceSnapshots,
                  finalStepWorkspaceSnapshots,
                  undoRecords,
                },
                stepIndex
              );
          const concurrentGroup = concurrentGroupArtifacts?.group;
          if (concurrentGroup && stepIndex !== concurrentGroup.startIndex) {
            continue;
          }

          const {
            workspaceSnapshot: targetSnapshot,
            undoRecord: effectiveUndoRecord,
          } = getStepOutputArtifacts(
            {
              isViewingHistory,
              historyOutputs,
              workspaceSnapshots,
              finalStepWorkspaceSnapshots,
              undoRecords,
            },
            msgTarget
          );
          const indexedSnapshot =
            concurrentGroupArtifacts?.groupSnapshot ?? targetSnapshot;
          const effectiveSnapshot = fill
            ? fill.snapshot(indexedSnapshot)
            : indexedSnapshot;

          const rawStepOutputs = (stepOutputsMap.get(key) ??
            []) as CliOutputType[];
          const stepOutputs = fill
            ? rawStepOutputs.map(fill.output)
            : rawStepOutputs;
          const undoTarget: UndoExecutionTarget = isFinalStep
            ? { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: stepIndex }
            : { kind: FINAL_STEP_PHASES.QUEUE, stepIndex };
          const label = isFinalStep
            ? formatFinalPassLabel(stepIndex + 1)
            : concurrentGroup
              ? formatParallelStepsLabel(concurrentGroup)
              : getQueueStepLabel(stepIndex, workflowSteps[stepIndex]?.name);

          const entry = buildStepChangeEntry({
            target: undoTarget,
            label,
            stepOutputs,
            snapshot: effectiveSnapshot,
            undoRecord: effectiveUndoRecord,
          });
          if (entry) entries.push(entry);
        }

        return { entries, summary: summarizeWorkflowChangeEntries(entries) };
      } catch (error) {
        WebviewLog.error(
          "[undo] Failed to build workflow change data; disabling workflow undo",
          getErrorMessage(error)
        );
        return emptyWorkflowChangeData();
      }
    },
    [
      showChangeActions,
      allMessages,
      finalStepWorkspaceSnapshots,
      historyOutputs,
      importedSequenceBoundary,
      isReadOnlyImportedOutput,
      isViewingHistory,
      lastCliIndexPerStep,
      parallelGroups,
      stepOutputsMap,
      undoRecords,
      uniqueStepTargets,
      workflowSteps,
      workspaceSnapshots,
    ]
  );
  const workflowChangeData = useMemo(
    () => computeWorkflowChangeData(),
    [computeWorkflowChangeData]
  );

  const openMinimapDialog = useCallback(
    async ({
      target,
      snapshot,
      input,
      redoInstructions,
      intent,
      stepLabel,
      stepName,
      mode = UNDO_REDO_DIRECTIONS.UNDO,
    }: OpenMinimapDialogInput) => {
      if (!runAddress) return;
      let hydratedSnapshot: WorkspaceSnapshot | undefined;
      try {
        hydratedSnapshot = await hydrateSnapshot(
          requestSnapshotContent,
          runAddress,
          target,
          snapshot
        );
      } catch {
        reportWorkspaceSnapshotContentFailure();
        return;
      }
      const hydratedInput = input
        ? {
            ...input,
            snapshotOnlyFiles: input.snapshotOnlyFiles.map(
              (file) =>
                resolveSnapshotFileMatch(
                  hydratedSnapshot?.changedFiles ?? [],
                  file.path
                ) ?? file
            ),
          }
        : undefined;
      setMinimapDialogState({
        mode,
        intent,
        target,
        address: runAddress,
        input: hydratedInput,
        redoInstructions,
        stepLabel,
        stepName,
        requestId: generateId(),
      });
    },
    [requestSnapshotContent, runAddress]
  );

  const handlePromptViewMeta = useCallback(
    async (
      target: OutputMessageTarget,
      promptUndo: OutputRowPromptUndoMeta | undefined,
      stepLabel?: string,
      stepName?: string
    ) => {
      if (!promptUndo || !runAddress) return;
      const undoTarget = toUndoExecutionTarget(target);
      let workspaceSnapshot: WorkspaceSnapshot | undefined;
      let allStepOutputs = promptUndo.allStepOutputs;
      try {
        // Paged run view: the dialog's instructions and previews come from
        // patches and content that are stubbed until their pages are loaded.
        let snapshot = promptUndo.workspaceSnapshot;
        // Awaiting only when something is stubbed keeps the unpaged path as
        // synchronous as it was (the snapshot request goes out in this tick).
        if (hasStubbedBodies(allStepOutputs, [snapshot])) {
          const { pages } = await loadBodiesFor(allStepOutputs, [snapshot]);
          const fill = bodyFillFor(pages);
          allStepOutputs = allStepOutputs.map(fill.output);
          snapshot = fill.snapshot(snapshot);
        }
        workspaceSnapshot = await hydrateSnapshot(
          requestSnapshotContent,
          runAddress,
          undoTarget,
          snapshot
        );
      } catch (error) {
        reportBodiesOrSnapshotFailure(error);
        return;
      }
      const alreadyUndone =
        promptUndo.undoRecord != null && promptUndo.undoRecord.isRedone !== true
          ? promptUndo.undoRecord.redoInstructions
          : undefined;
      const input = buildUndoDialogInputForPrompt(
        undoTarget,
        allStepOutputs,
        workspaceSnapshot,
        promptUndo.workspacePath,
        alreadyUndone
      );
      openMinimapDialog({
        target: undoTarget,
        input,
        redoInstructions: alreadyUndone,
        intent: UNDO_DIALOG_INTENTS.VIEW,
        stepLabel,
        stepName,
      });
    },
    [openMinimapDialog, requestSnapshotContent, runAddress]
  );

  // Widened past `CliHeaderRow` so a parallel group's header row — which
  // carries the same group-wide `promptUndo` meta — reuses this handler.
  const handlePromptView = useCallback(
    (row: CliHeaderRow | ParallelGroupHeaderRow) => {
      if (isReadOnlyImportedOutput(row.sequence)) {
        return;
      }
      handlePromptViewMeta(
        row.target,
        row.promptUndo,
        "stepLabel" in row ? row.stepLabel : undefined,
        "stepName" in row ? row.stepName : undefined
      );
    },
    [
      handlePromptViewMeta,
      historyOutputs,
      importedSequenceBoundary,
      isReadOnlyImportedOutput,
      isViewingHistory,
    ]
  );

  const handleFileUndo = useCallback(
    async (row: StructuredEventRow, request: OutputRowFileUndoRequest) => {
      if (isReadOnlyImportedOutput(row.sequence)) {
        return;
      }
      const target = toUndoExecutionTarget(row.target);
      const stepOutputs = stepOutputsMap.get(getTargetKey(row.target));
      const workspacePath =
        stepOutputs && stepOutputs.length > 0
          ? (stepOutputs[stepOutputs.length - 1]?.workingDirectory ?? "")
          : "";
      const showRedo = hasFileRedoInstruction(row.undoRecord, request.path);

      if (showRedo) {
        const fileRedoInstruction = row.undoRecord?.redoInstructions.find(
          (item) => sameFilePath(item.path, request.path)
        );
        if (fileRedoInstruction) {
          openMinimapDialog({
            target,
            redoInstructions: [fileRedoInstruction],
            intent: UNDO_DIALOG_INTENTS.ACT,
            mode: UNDO_REDO_DIRECTIONS.REDO,
          });
          return;
        }
      }

      const indexedChange = row.workspaceSnapshot
        ? resolveSnapshotFileMatch(
            row.workspaceSnapshot.changedFiles,
            request.path,
            workspacePath
          )
        : undefined;
      let workspaceSnapshot = row.workspaceSnapshot;
      let undoEvent = request.event;
      let patchSource = {
        oldContent: request.oldContent,
        newContent: request.newContent,
        structuredPatch: request.structuredPatch,
      };
      try {
        // Paged run view: the snapshot's patch (and, defensively, the event's
        // own bodies) are stubbed until their pages are loaded.
        const pageIds = collectBodyPageIds([], [row.workspaceSnapshot]);
        if (request.event.body) pageIds.push(request.event.body.pageId);
        if (pageIds.length > 0) {
          const pages = await loadRunViewPages(pageIds);
          workspaceSnapshot = fillSnapshotPatches(workspaceSnapshot, pages);
          if (request.event.body) {
            undoEvent = fillEventBody(request.event, pages);
            const data = undoEvent.data as {
              oldContent?: string;
              newContent?: string;
              structuredPatch?: typeof request.structuredPatch;
            };
            patchSource = {
              oldContent: request.oldContent ?? data.oldContent,
              newContent: request.newContent ?? data.newContent,
              structuredPatch: request.structuredPatch ?? data.structuredPatch,
            };
          }
        }
        if (indexedChange?.contentAvailableOnDemand && runAddress) {
          workspaceSnapshot = await hydrateSnapshot(
            requestSnapshotContent,
            runAddress,
            target,
            workspaceSnapshot
          );
        }
      } catch (error) {
        reportBodiesOrSnapshotFailure(error);
        return;
      }

      const input = buildUndoDialogInputForSpecificEvent(
        target,
        request.eventIndex,
        request.path,
        undoEvent,
        workspaceSnapshot,
        workspacePath,
        patchSource
      );

      openMinimapDialog({
        target,
        input,
        redoInstructions: undefined,
        intent: UNDO_DIALOG_INTENTS.ACT,
      });
    },
    [
      historyOutputs,
      importedSequenceBoundary,
      isReadOnlyImportedOutput,
      isViewingHistory,
      openMinimapDialog,
      requestSnapshotContent,
      runAddress,
      stepOutputsMap,
    ]
  );

  const handleWorkflowView = useCallback(() => {
    if (!runAddress) return;
    const openWorkflowDialog = (entries: WorkflowStepEntry[]) => {
      setWorkflowDialogState({
        mode: UNDO_REDO_DIRECTIONS.UNDO,
        intent: UNDO_DIALOG_INTENTS.VIEW,
        address: runAddress,
        entries,
        workflowName: workflowDisplayName,
        requestId: generateId(),
      });
    };
    const getSnapshot = (entry: WorkflowStepEntry) => {
      if (isViewingHistory && historyOutputs) {
        return entry.target.kind === FINAL_STEP_PHASES.FINAL_STEP
          ? historyOutputs.finalStepOutputs?.[entry.target.loopIndex]
              ?.workspaceSnapshot
          : historyOutputs.promptOutputs[entry.target.stepIndex]
              ?.workspaceSnapshot;
      }
      return entry.target.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? finalStepWorkspaceSnapshots[entry.target.loopIndex]
        : workspaceSnapshots[entry.target.stepIndex];
    };
    const needsSnapshotContent = workflowChangeData.entries.some((entry) =>
      getSnapshot(entry)?.changedFiles.some(
        (change) => change.contentAvailableOnDemand
      )
    );
    // Paged run view: the entries above were built from stubs; the dialog needs
    // the patches and contents behind them, so it opens on entries rebuilt from
    // filled outputs and snapshots.
    const stepOutputsList = [...stepOutputsMap.values()].flat();
    const snapshotsList = [
      ...Object.values(workspaceSnapshots),
      ...Object.values(finalStepWorkspaceSnapshots),
      ...(historyOutputs
        ? [
            ...Object.values(historyOutputs.promptOutputs),
            ...Object.values(historyOutputs.finalStepOutputs ?? {}),
          ].map((output) => output.workspaceSnapshot)
        : []),
    ];
    const needsBodies = hasStubbedBodies(stepOutputsList, snapshotsList);
    if (!needsSnapshotContent && !needsBodies) {
      openWorkflowDialog(workflowChangeData.entries);
      return;
    }
    const loadEntries = async (): Promise<WorkflowStepEntry[]> => {
      const { pages } = await loadBodiesFor(stepOutputsList, snapshotsList);
      return computeWorkflowChangeData(bodyFillFor(pages)).entries;
    };
    const hydrateEntries = (baseEntries: WorkflowStepEntry[]) =>
      hydrateWorkflowStepEntries({
        entries: baseEntries,
        address: runAddress,
        requestContent: requestSnapshotContent,
        getSnapshot,
        getWorkspaceRoot: (target) =>
          stepOutputsMap
            .get(getTargetKey(toOutputMessageTarget(target)))
            ?.find((output) => output.workingDirectory)?.workingDirectory,
      });
    // Without stubbed bodies the snapshot requests go out synchronously, as
    // they always did.
    void (
      needsBodies
        ? loadEntries().then(hydrateEntries)
        : hydrateEntries(workflowChangeData.entries)
    )
      .then(openWorkflowDialog)
      .catch(reportBodiesOrSnapshotFailure);
  }, [
    historyOutputs,
    importedSequenceBoundary,
    isReadOnlyImportedOutput,
    isViewingHistory,
    finalStepWorkspaceSnapshots,
    requestSnapshotContent,
    runAddress,
    computeWorkflowChangeData,
    workflowChangeData.entries,
    workflowDisplayName,
    stepOutputsMap,
    workspaceSnapshots,
  ]);

  const closeMinimapDialog = useCallback(() => {
    setMinimapDialogState(null);
  }, []);

  const closeWorkflowDialog = useCallback(() => {
    setWorkflowDialogState(null);
  }, []);

  return {
    closeMinimapDialog,
    closeWorkflowDialog,
    handleFileUndo,
    handlePromptView,
    handlePromptViewMeta,
    handleWorkflowView,
    minimapDialogState,
    openMinimapDialog,
    workflowDialogState,
    workflowChangeEntries: workflowChangeData.entries,
    workflowChangeSummary: workflowChangeData.summary,
  };
}
