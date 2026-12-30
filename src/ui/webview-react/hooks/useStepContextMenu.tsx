import { useState, useCallback } from "react";
import {
  ContextMenu,
  type ContextMenuState,
} from "../components/shared/ContextMenu";
import { ResetConfirmModal } from "../components/shared/ResetConfirmModal";
import { ConfirmDeleteOperationModal } from "../components/shared/ConfirmDeleteOperationModal";
import { sendMessage } from "@messaging/sendMessage";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  type ExecutionState,
} from "../types/messages";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import { useEditorStore } from "@store/editorStore";
import { executionOwnsCurrentStep } from "@utils/status";
import { buildWorkflowStepEnabledUpdate } from "@utils/stepEnabledToggle";
import { readWorkflowStepFromClipboard } from "@utils/workflowStepSerialization";
import {
  getStepSessionDetails,
  type StepRuntimeMetaSnapshot,
} from "@utils/stepMetadataClipboard";
import {
  buildLiveStepControlMenuItems,
  buildReplyToStepMenuItem,
  buildStepCopyMenuItems,
  buildStepOutputFilterMenuItems,
  buildStepGroupingMenuItems,
  buildQueuedStepHandoffMenuItems,
  isParallelGroupTopologyLocked,
  getPresentOutputTargetKeys,
} from "@utils/stepContextMenuItems";
import type { ParallelGroupDefinition } from "@root/types/CtrlYokeTypes";
import type { ReorderPromptsMessage } from "@root/types/WebviewMessageTypes";
import type { CliOutput } from "@store/workflowStore";
import { useLatestStepPrompt } from "@hooks/useLatestStepOutput";
import {
  postRunLifecycleMutation,
  postSetStartPositionMutation,
} from "../utils/workflowMutation";
import { useSteerTargets } from "@hooks/useSteerTargets";
import { useSubWorkflowStepMenuItems } from "@hooks/useSubWorkflowStepMenuItems";
import { useIsViewingInlineProjection } from "@hooks/useIsViewingInlineProjection";
import { useIsStepListBlocked } from "@hooks/useIsStepListBlocked";
import {
  findSteerTargetForStep,
  getSteerDraftDisabledReason,
} from "@utils/steerTargets";
import {
  STEP_STATUS,
  USER_FEEDBACK_SEVERITY,
  WORKTREE_POSITION_DIRECTIONS,
  type StepStatus,
  type WorktreePositionDirection,
} from "@root/types/DashboardConstants";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { getExecutionPreviewEditorSnapshot } from "@utils/executionPreview";
import { notifyUser } from "@utils/notifyUser";
import { useUiStore } from "@store/uiStore";
import { getEditableLinkedPreset } from "./useLinkedPreset";
import { useSaveStepPresetStore } from "@store/saveStepPresetStore";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { getTargetKey } from "@utils/outputProjection";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import {
  getProtectedFailureIndices,
  getSelectionCapabilities,
  getStepCapabilities,
  getStepCapabilityDisabledReason,
} from "@utils/stepCapabilities";
import { getStepInsertAvailability } from "@utils/stepInsertAvailability";
import {
  buildAddStepMenuItems,
  buildAddStepSubmenu,
  type AddStepPresetMenu,
  type NewStepKind,
} from "@utils/addStepMenu";
import {
  remapIndicesThroughPermutation,
  shiftSelectedBlock,
} from "@utils/stepMultiSelection";

const SHELL_WORKFLOW_ID = "_shell";
const CANNOT_REMOVE_STEP_TITLE = "This step can't be removed from the queue";
const EMPTY_TARGET_KEYS: readonly string[] = [];
const EMPTY_ORDERED_ENTRIES: readonly OrderedHistoryEntry[] = [];

interface UseStepContextMenuOptions {
  isExternallyManaged: boolean;
  externalReadOnlyLabel?: string;
  /** False where steps cannot be selected; the selection entries disable. */
  allowSelection?: boolean;
  canChangeStartPosition: boolean;
  canPasteStep: boolean;
  executionState: ExecutionState;
  confirmResetOperations: boolean;
  confirmDeleteOperations: boolean;
  totalSteps: number;
  currentStep: number;
  pendingRewind?: { fromStepIndex: number };
  parallelGroups?: readonly ParallelGroupDefinition[];
  pendingGroups?: ReorderPromptsMessage["pendingGroups"];
  /** Inserts an empty step of a kind after a queue index and opens it. */
  onAddStep: (kind: NewStepKind, afterIndex: number) => void;
  /** The preset submenus of **Insert step after**; absent shows none. */
  presetMenu?: AddStepPresetMenu;
}

interface OpenContextMenuParams {
  step: WorkflowStep;
  /** Position in current (post-reorder) step array — used for SET_START_POSITION */
  setPositionTarget: number;
  /** Original absolute index in steps[] — used for DELETE_PROMPT */
  deleteIndex: number;
  isCurrentStep: boolean;
  isExecutionTargetLocked: boolean;
  direction: WorktreePositionDirection;
  /** Latest CLI output for this step, used to build the Copy Metadata text (session ID, tokens, cost) */
  latestOutput?: CliOutput | null;
  latestPrompt?: string;
  /** Cached runtime metadata (session ID, elapsed, context window) — used before/without a full CliOutput */
  runtimeMeta?: StepRuntimeMetaSnapshot;
  /** Live context-window telemetry while this step is currently running */
  liveContextWindow?: { used: number; size: number };
  /** The status the row shows, which decides a workflow step's open target. */
  status?: StepStatus;
}

const lifecycleMessageTarget = {
  postMessage: (message: unknown) => {
    const { type, ...payload } = message as { type: string } & Record<
      string,
      unknown
    >;
    sendMessage(type, payload);
  },
};

/** Pending-slice order (0..pendingCount-1) with two positions swapped. */
function buildAdjacentSwapOrder(
  pendingCount: number,
  fromIndex: number,
  toIndex: number
): number[] {
  const order = Array.from({ length: pendingCount }, (_, i) => i);
  [order[fromIndex], order[toIndex]] = [order[toIndex], order[fromIndex]];
  return order;
}

export function useStepContextMenu({
  isExternallyManaged,
  externalReadOnlyLabel,
  allowSelection = true,
  canChangeStartPosition,
  canPasteStep,
  executionState,
  confirmResetOperations,
  confirmDeleteOperations,
  totalSteps,
  currentStep,
  pendingRewind,
  parallelGroups = [],
  pendingGroups = [],
  onAddStep,
  presetMenu,
}: UseStepContextMenuOptions) {
  const displayedViewAddress = useUiStore((s) => s.displayedViewAddress);
  const activeWorkflowId = useUiStore((s) => s.activeWorkflowId);
  const steerTargets = useSteerTargets(activeWorkflowId);
  const isInlineProjection = useIsViewingInlineProjection();
  const isStepListBlocked = useIsStepListBlocked();
  const outputFilters = useUiStore((s) => s.outputFilters);
  const toggleHiddenOutputTarget = useUiStore(
    (s) => s.toggleHiddenOutputTarget
  );
  const soloOutputTargets = useUiStore((s) => s.soloOutputTargets);
  const isViewingHistory = useUiStore((s) => s.isViewingHistory);
  const steps = useWorkflowStore((s) => s.steps);
  const finalStepPhase = useWorkflowStore((s) => s.finalStepPhase);
  const getLatestPrompt = useLatestStepPrompt();
  const { buildSubWorkflowMenuItems, childRunDeleteModal } =
    useSubWorkflowStepMenuItems();
  const outputFilterWorkflowKey = displayedViewAddress
    ? workflowViewAddressKey(displayedViewAddress)
    : SHELL_WORKFLOW_ID;
  const hiddenOutputKeys =
    outputFilters[outputFilterWorkflowKey]?.hiddenTargetKeys ??
    EMPTY_TARGET_KEYS;
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [setPositionIndex, setSetPositionIndex] = useState<number | null>(null);
  const [pendingDeleteIndices, setPendingDeleteIndices] = useState<
    number[] | null
  >(null);

  const handleDeleteSteps = useCallback(
    (indices: number[]) => {
      if (!confirmDeleteOperations) {
        sendMessage(MESSAGE_TYPES.DELETE_PROMPT, { indices });
        if (indices.length > 1) useEditorStore.getState().clearMultiSelection();
        return;
      }
      setPendingDeleteIndices(indices);
    },
    [confirmDeleteOperations]
  );

  const handleSetStartPosition = useCallback(
    (target: number) => {
      if (!confirmResetOperations) {
        postSetStartPositionMutation(lifecycleMessageTarget, {
          type: MESSAGE_TYPES.SET_START_POSITION,
          toIndex: target,
        });
      } else {
        setSetPositionIndex(target);
      }
    },
    [confirmResetOperations]
  );

  // Swaps a pending step with its neighbor. Used by the Move Up/Down menu
  // items — a keyboard/tap-friendly alternative to drag-to-reorder, notably
  // for StepChipRail which has no drag surface of its own.
  const moveQueueStep = useCallback(
    (
      pendingIndex: number,
      targetPendingIndex: number,
      selectedIndices?: number[]
    ) => {
      const pendingCount = totalSteps - currentStep;
      if (targetPendingIndex < 0 || targetPendingIndex >= pendingCount) return;
      let newPendingOrder = buildAdjacentSwapOrder(
        pendingCount,
        pendingIndex,
        targetPendingIndex
      );
      if (selectedIndices && selectedIndices.length > 1) {
        newPendingOrder = shiftSelectedBlock(
          Array.from({ length: pendingCount }, (_, index) => index),
          selectedIndices.map((index) => index - currentStep),
          targetPendingIndex < pendingIndex ? "up" : "down"
        );
      }
      const absolutePermutation = newPendingOrder.map(
        (index) => index + currentStep
      );
      const nextPendingGroups = pendingGroups.map((pendingGroup) => {
        const group = parallelGroups.find(
          (candidate) => candidate.id === pendingGroup.id
        );
        if (!group) return pendingGroup;
        const remapped = remapIndicesThroughPermutation(
          Array.from(
            { length: group.endIndex - group.startIndex + 1 },
            (_, offset) => group.startIndex + offset
          ),
          absolutePermutation,
          currentStep
        );
        return {
          ...pendingGroup,
          start: Math.min(...remapped) - currentStep,
          end: Math.max(...remapped) - currentStep,
        };
      });
      sendMessage(MESSAGE_TYPES.REORDER_PROMPTS, {
        newPendingOrder,
        pendingGroups: nextPendingGroups,
      });
      const editorStore = useEditorStore.getState();
      if (editorStore.multiSelection) {
        const indices = remapIndicesThroughPermutation(
          editorStore.multiSelection.indices,
          absolutePermutation,
          currentStep
        );
        const anchorIndex = remapIndicesThroughPermutation(
          [editorStore.multiSelection.anchorIndex],
          absolutePermutation,
          currentStep
        )[0];
        if (anchorIndex !== undefined) {
          useEditorStore.setState({ multiSelection: { indices, anchorIndex } });
        }
      }
      if (editorStore.selectionTarget.kind === FINAL_STEP_PHASES.QUEUE) {
        editorStore.cancelEdit();
      }
    },
    [currentStep, parallelGroups, pendingGroups, totalSteps]
  );

  const openContextMenu = useCallback(
    (
      x: number,
      y: number,
      {
        step,
        setPositionTarget,
        deleteIndex,
        isCurrentStep,
        isExecutionTargetLocked,
        direction,
        latestOutput,
        latestPrompt,
        runtimeMeta,
        liveContextWindow,
        status,
      }: OpenContextMenuParams
    ) => {
      const stepToggleLabel = step.enabled === false ? "Enable" : "Disable";
      const capabilityContext = {
        currentStep,
        executionState,
        pendingRewindBoundary: pendingRewind?.fromStepIndex,
        isExternallyManaged,
        isExecutionTargetLocked,
        totalSteps,
        parallelGroups,
        protectedFailureIndices: getProtectedFailureIndices(steps, {
          currentStep,
          executionState,
          parallelGroups,
        }),
      };
      const capabilities = getStepCapabilities(
        step,
        deleteIndex,
        capabilityContext
      );
      // Shared by Delete and the two items that also take the step out of
      // the queue (Move to Editor, Send as Steer).
      const deleteDisabledReason = capabilities.canDelete
        ? undefined
        : externalReadOnlyLabel && isExternallyManaged
          ? externalReadOnlyLabel
          : (getStepCapabilityDisabledReason(
              capabilityContext,
              "delete",
              deleteIndex,
              step
            ) ?? CANNOT_REMOVE_STEP_TITLE);
      const editorSelection = useEditorStore.getState();
      const selectedIndices =
        editorSelection.multiSelection?.indices ??
        (editorSelection.selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
          ? [editorSelection.selectionTarget.index]
          : []);
      const hasQueueSelection = selectedIndices.length > 0;
      const isPressedStepSelected = selectedIndices.includes(deleteIndex);
      const hasMultiSelection = selectedIndices.length > 1;
      const selectedExecutionTargetLocked =
        executionOwnsCurrentStep(executionState, finalStepPhase) &&
        selectedIndices.includes(currentStep);
      const selectionCapabilityContext = {
        ...capabilityContext,
        isExecutionTargetLocked: selectedExecutionTargetLocked,
      };
      const bulkCapabilities = getSelectionCapabilities(
        selectedIndices,
        steps,
        selectionCapabilityContext
      );
      const firstBulkLockedIndex = selectedIndices.find((index) => {
        const selectedStep = steps[index];
        return (
          !selectedStep ||
          !getStepCapabilities(selectedStep, index, selectionCapabilityContext)
            .canDelete
        );
      });
      const bulkDisabledReason =
        firstBulkLockedIndex === undefined
          ? undefined
          : (getStepCapabilityDisabledReason(
              selectionCapabilityContext,
              "delete",
              firstBulkLockedIndex,
              steps[firstBulkLockedIndex]
            ) ?? "Cannot change a completed or running step");
      const bulkDisabledTitle = bulkDisabledReason
        ? /completed|currently executing|preserved step/i.test(
            bulkDisabledReason
          )
          ? `${bulkDisabledReason}. Remove completed or running steps from the selection to enable this action.`
          : bulkDisabledReason
        : undefined;
      const selectionDisabled = {
        disabled: !allowSelection,
        disabledTitle: allowSelection ? undefined : externalReadOnlyLabel,
      };
      const selectionMenuItems = [
        {
          label: "Select All",
          icon: "codicon-check-all",
          ...selectionDisabled,
          onClick: () => useEditorStore.getState().selectAllSteps(),
        },
        ...(hasQueueSelection &&
        !(selectedIndices.length === 1 && isPressedStepSelected)
          ? [
              {
                label: "Select to Here",
                icon: "codicon-selection",
                ...selectionDisabled,
                onClick: () =>
                  useEditorStore
                    .getState()
                    .extendMultiSelectionByRange(deleteIndex),
              },
            ]
          : []),
        ...(hasQueueSelection && !isPressedStepSelected
          ? [
              {
                label: "Add to Selection",
                icon: "codicon-add",
                ...selectionDisabled,
                onClick: () =>
                  useEditorStore.getState().toggleMultiSelection(deleteIndex),
              },
            ]
          : []),
        ...(hasMultiSelection && isPressedStepSelected
          ? [
              {
                label: "Remove from Selection",
                icon: "codicon-remove",
                disabled: false,
                onClick: () =>
                  useEditorStore.getState().toggleMultiSelection(deleteIndex),
              },
            ]
          : []),
        ...(hasMultiSelection
          ? [
              {
                label: "Clear Selection",
                icon: "codicon-clear-all",
                disabled: false,
                onClick: () => useEditorStore.getState().clearMultiSelection(),
              },
            ]
          : []),
      ];
      const insertAvailability = getStepInsertAvailability({
        isExternallyManaged,
        externalReadOnlyLabel,
        canPasteStep,
        executionState,
      });

      // Move Up/Down only applies to the pending queue (direction "forward");
      // done/completed steps (direction "rewind") can't be reordered.
      const pendingIndex = deleteIndex - currentStep;
      const pendingCount = totalSteps - currentStep;
      const queueLockedTitle = isExternallyManaged
        ? (externalReadOnlyLabel ?? "Read-only — external workflow")
        : "Cannot reorder steps while workflow is cancelling";
      // A running step stays pinned at pending position 0 (mirrors the drag
      // pinning in WorkflowStepsPanel/StepChipRail): it can't move, and
      // nothing else can move into its slot.
      const moveUpBlockedByPin =
        executionOwnsCurrentStep(executionState, finalStepPhase) &&
        pendingIndex - 1 === 0;
      const bulkMove =
        hasMultiSelection &&
        isPressedStepSelected &&
        bulkCapabilities.canReorder;
      const selectedPendingIndices = selectedIndices.map(
        (index) => index - currentStep
      );
      const bulkMoveUpDisabled =
        selectedPendingIndices.length === 0 ||
        Math.min(...selectedPendingIndices) <=
          (executionOwnsCurrentStep(executionState, finalStepPhase) ? 1 : 0);
      const bulkMoveDownDisabled =
        selectedPendingIndices.length === 0 ||
        Math.max(...selectedPendingIndices) >= pendingCount - 1;
      const moveUpDisabled = bulkMove
        ? bulkMoveUpDisabled
        : !capabilities.canReorder || pendingIndex <= 0 || moveUpBlockedByPin;
      const moveUpDisabledTitle = !capabilities.canReorder
        ? (getStepCapabilityDisabledReason(
            capabilityContext,
            "reorder",
            deleteIndex,
            step
          ) ?? queueLockedTitle)
        : pendingIndex <= 0
          ? "Already at the top of the queue"
          : moveUpBlockedByPin
            ? "Cannot move above the currently executing step"
            : undefined;
      const moveDownDisabled = bulkMove
        ? bulkMoveDownDisabled
        : !capabilities.canReorder || pendingIndex >= pendingCount - 1;
      const moveDownDisabledTitle = !capabilities.canReorder
        ? (getStepCapabilityDisabledReason(
            capabilityContext,
            "reorder",
            deleteIndex,
            step
          ) ?? queueLockedTitle)
        : pendingIndex >= pendingCount - 1
          ? "Already at the bottom of the queue"
          : undefined;
      const targetKey = getTargetKey({
        kind: FINAL_STEP_PHASES.QUEUE,
        index: deleteIndex,
      });
      const workflowState = useWorkflowStore.getState();
      const outputEntries = isViewingHistory
        ? (workflowState.historyOutputs?.orderedEntries ??
          EMPTY_ORDERED_ENTRIES)
        : workflowState.liveOrderedEntries;
      const presentOutputTargetKeys = getPresentOutputTargetKeys(outputEntries);
      const allPresentTargetKeys = presentOutputTargetKeys.includes(targetKey)
        ? presentOutputTargetKeys
        : [...presentOutputTargetKeys, targetKey];
      const containingGroup = parallelGroups.find(
        (group) =>
          deleteIndex >= group.startIndex && deleteIndex <= group.endIndex
      );
      const groupingDisabled =
        isExternallyManaged ||
        executionState === EXECUTION_STATES.CANCELLING ||
        (containingGroup
          ? isParallelGroupTopologyLocked(
              containingGroup,
              useWorkflowStore.getState().steps,
              currentStep,
              executionState,
              finalStepPhase
            )
          : false);
      const groupingItems = buildStepGroupingMenuItems({
        stepIndex: deleteIndex,
        currentStep,
        steps: useWorkflowStore.getState().steps,
        parallelGroups,
        executionState,
        finalStepPhase,
        disabled: groupingDisabled,
        disabledTitle: isExternallyManaged
          ? (externalReadOnlyLabel ?? "Read-only — external workflow")
          : groupingDisabled
            ? "Cannot change a settled or executing parallel group"
            : undefined,
        onReorder: (newPendingOrder, nextPendingGroups) =>
          sendMessage(MESSAGE_TYPES.REORDER_PROMPTS, {
            newPendingOrder,
            pendingGroups: nextPendingGroups,
          }),
      });
      setContextMenu({
        x,
        y,
        items: [
          ...buildSubWorkflowMenuItems(
            step,
            status ?? step.status,
            step._runtime?.stepId
          ),
          ...selectionMenuItems,
          { type: "divider" as const },
          ...buildStepCopyMenuItems({
            step,
            slotNumber: deleteIndex + 1,
            latestOutput,
            latestPrompt: latestPrompt ?? getLatestPrompt(deleteIndex),
            runtimeMeta,
            isCurrent: isCurrentStep,
            liveContextWindow,
          }),
          { type: "divider" as const },
          buildReplyToStepMenuItem({
            step,
            ...getStepSessionDetails(step, latestOutput, runtimeMeta),
            sourceLabel: `Step ${deleteIndex + 1}`,
          }),
          ...buildLiveStepControlMenuItems({
            workflowId: activeWorkflowId,
            stepIndex: deleteIndex,
            isRunning: step.status === STEP_STATUS.RUNNING,
            target: findSteerTargetForStep(steerTargets, deleteIndex),
            draftDisabledReason: getSteerDraftDisabledReason({
              ...useEditorStore.getState(),
              isExternallyManaged,
            }),
            isExternallyManaged,
          }),
          { type: "divider" as const },
          ...buildStepOutputFilterMenuItems({
            hidden: hiddenOutputKeys.includes(targetKey),
            onToggle: () =>
              toggleHiddenOutputTarget(outputFilterWorkflowKey, targetKey),
            onSolo: () =>
              soloOutputTargets(
                outputFilterWorkflowKey,
                [targetKey],
                allPresentTargetKeys
              ),
          }),
          {
            label: "Dry Run Step",
            icon: "codicon-telescope",
            disabled: false,
            onClick: () => {
              useExecutionPreviewStore
                .getState()
                .open(
                  { kind: "step", stepIndex: deleteIndex },
                  getExecutionPreviewEditorSnapshot()
                );
            },
          },
          {
            label: "Paste Step",
            icon: "codicon-clippy",
            disabled: insertAvailability.disabled,
            disabledTitle: insertAvailability.disabledTitle,
            onClick: () => {
              void readWorkflowStepFromClipboard()
                .then((clipboardStep) => {
                  sendMessage(MESSAGE_TYPES.INSERT_WORKFLOW_STEP, {
                    afterIndex: deleteIndex,
                    step: clipboardStep,
                  });
                })
                .catch(() => {
                  notifyUser(
                    "Clipboard does not contain a workflow step",
                    USER_FEEDBACK_SEVERITY.WARNING
                  );
                });
            },
          },
          buildAddStepSubmenu("Insert step after", {
            afterIndex: deleteIndex,
            ...insertAvailability,
            onAddStep,
            presetMenu,
          }),
          ...(hasMultiSelection ||
          isExternallyManaged ||
          !getEditableLinkedPreset(step)
            ? []
            : [
                {
                  label: "Edit Preset…",
                  icon: "codicon-edit",
                  disabled: false,
                  onClick: () => getEditableLinkedPreset(step)?.open(),
                },
              ]),
          ...(hasMultiSelection
            ? []
            : [
                {
                  label: "Save as Preset…",
                  icon: "codicon-save-as",
                  disabled: isStepListBlocked,
                  disabledTitle: isStepListBlocked
                    ? externalReadOnlyLabel
                    : undefined,
                  onClick: () =>
                    useSaveStepPresetStore.getState().open(step, deleteIndex),
                },
              ]),
          // Both reposition or discard the parent's run, which the host refuses
          // for a projection.
          ...(isInlineProjection
            ? []
            : [
                { type: "divider" as const },
                {
                  label: "Set Start Position",
                  icon:
                    direction === WORKTREE_POSITION_DIRECTIONS.REWIND
                      ? "codicon-debug-reverse-continue"
                      : "codicon-debug-step-over",
                  disabled: !canChangeStartPosition || isCurrentStep,
                  disabledTitle: isExternallyManaged
                    ? externalReadOnlyLabel
                    : isCurrentStep
                      ? "Already the current start position"
                      : "Cannot change start position while workflow is running",
                  onClick: () => handleSetStartPosition(setPositionTarget),
                },
                ...(pendingRewind?.fromStepIndex === deleteIndex
                  ? [
                      {
                        label: "Discard Continuation",
                        icon: "codicon-discard",
                        disabled: isExternallyManaged,
                        disabledTitle:
                          externalReadOnlyLabel ??
                          "Read-only — external workflow",
                        onClick: () =>
                          postRunLifecycleMutation(lifecycleMessageTarget, {
                            type: MESSAGE_TYPES.DISCARD_CONTINUATION,
                          }),
                      },
                    ]
                  : []),
              ]),
          ...(direction === "forward"
            ? [
                { type: "divider" as const },
                ...buildQueuedStepHandoffMenuItems({
                  step,
                  stepIndex: deleteIndex,
                  workflowId: activeWorkflowId,
                  removeDisabledReason: deleteDisabledReason,
                  steerTargets,
                }),
                { type: "divider" as const },
                {
                  label: "Move Up",
                  icon: "codicon-arrow-up",
                  disabled: moveUpDisabled,
                  disabledTitle: moveUpDisabledTitle,
                  onClick: () =>
                    moveQueueStep(
                      pendingIndex,
                      pendingIndex - 1,
                      bulkMove ? selectedIndices : undefined
                    ),
                },
                {
                  label: "Move Down",
                  icon: "codicon-arrow-down",
                  disabled: moveDownDisabled,
                  disabledTitle: moveDownDisabledTitle,
                  onClick: () =>
                    moveQueueStep(
                      pendingIndex,
                      pendingIndex + 1,
                      bulkMove ? selectedIndices : undefined
                    ),
                },
              ]
            : []),
          ...(groupingItems.length > 0
            ? [{ type: "divider" as const }, ...groupingItems]
            : []),
          { type: "divider" },
          ...(hasMultiSelection && isPressedStepSelected
            ? (() => {
                const disable = selectedIndices.some(
                  (index) => steps[index]?.enabled !== false
                );
                return [
                  {
                    label: `${disable ? "Disable" : "Enable"} ${selectedIndices.length} steps`,
                    icon: disable ? "codicon-circle-slash" : "codicon-check",
                    disabled: !bulkCapabilities.canToggleEnabled,
                    disabledTitle: bulkCapabilities.canToggleEnabled
                      ? undefined
                      : bulkDisabledTitle,
                    onClick: () =>
                      sendMessage(MESSAGE_TYPES.UPDATE_STEPS, {
                        indices: selectedIndices,
                        properties: { enabled: !disable },
                      }),
                  },
                  {
                    label: `Delete ${selectedIndices.length} steps`,
                    icon: "codicon-trash",
                    disabled: !bulkCapabilities.canDelete,
                    disabledTitle: bulkCapabilities.canDelete
                      ? undefined
                      : bulkDisabledTitle,
                    onClick: () => handleDeleteSteps(selectedIndices),
                  },
                ];
              })()
            : [
                {
                  label: stepToggleLabel,
                  icon:
                    step.enabled === false
                      ? "codicon-check"
                      : "codicon-circle-slash",
                  disabled: !capabilities.canToggleEnabled,
                  disabledTitle: capabilities.canToggleEnabled
                    ? undefined
                    : externalReadOnlyLabel && isExternallyManaged
                      ? externalReadOnlyLabel
                      : getStepCapabilityDisabledReason(
                          capabilityContext,
                          "toggle",
                          deleteIndex,
                          step
                        ),
                  onClick: () => {
                    const enabled = step.enabled === false;
                    const update = buildWorkflowStepEnabledUpdate(
                      step,
                      enabled
                    );
                    sendMessage(MESSAGE_TYPES.UPDATE_PROMPT, {
                      index: deleteIndex,
                      text: update.text,
                      properties: update.properties,
                      clearProperties: update.clearProperties,
                      promptName: update.promptName,
                    });
                  },
                },
                {
                  label: "Delete",
                  icon: "codicon-trash",
                  disabled: !capabilities.canDelete,
                  disabledTitle: deleteDisabledReason,
                  onClick: () => handleDeleteSteps([deleteIndex]),
                },
              ]),
        ],
      });
    },
    [
      allowSelection,
      isStepListBlocked,
      canChangeStartPosition,
      canPasteStep,
      currentStep,
      executionState,
      finalStepPhase,
      handleDeleteSteps,
      handleSetStartPosition,
      onAddStep,
      presetMenu,
      isExternallyManaged,
      externalReadOnlyLabel,
      hiddenOutputKeys,
      moveQueueStep,
      outputFilterWorkflowKey,
      pendingRewind?.fromStepIndex,
      soloOutputTargets,
      totalSteps,
      toggleHiddenOutputTarget,
      parallelGroups,
      steps,
      getLatestPrompt,
      activeWorkflowId,
      steerTargets,
      isInlineProjection,
      isViewingHistory,
      buildSubWorkflowMenuItems,
    ]
  );

  const handleSetPositionConfirm = useCallback(() => {
    if (setPositionIndex === null) return;
    postSetStartPositionMutation(lifecycleMessageTarget, {
      type: MESSAGE_TYPES.SET_START_POSITION,
      toIndex: setPositionIndex,
    });
    setSetPositionIndex(null);
  }, [setPositionIndex]);

  const handleDeleteConfirm = useCallback(() => {
    if (pendingDeleteIndices === null) return;
    sendMessage(MESSAGE_TYPES.DELETE_PROMPT, { indices: pendingDeleteIndices });
    if (pendingDeleteIndices.length > 1) {
      useEditorStore.getState().clearMultiSelection();
    }
    setPendingDeleteIndices(null);
  }, [pendingDeleteIndices]);

  const handleDeleteSelection = useCallback(() => {
    const selection = useEditorStore.getState();
    const indices =
      selection.multiSelection?.indices ??
      (selection.selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
        ? [selection.selectionTarget.index]
        : []);
    if (indices.length === 0) return;
    const context = {
      currentStep,
      executionState,
      pendingRewindBoundary: pendingRewind?.fromStepIndex,
      isExternallyManaged,
      isExecutionTargetLocked:
        executionOwnsCurrentStep(executionState, finalStepPhase) &&
        indices.includes(currentStep),
      totalSteps,
      parallelGroups,
    };
    if (!getSelectionCapabilities(indices, steps, context).canDelete) return;
    handleDeleteSteps(indices);
  }, [
    currentStep,
    executionState,
    finalStepPhase,
    handleDeleteSteps,
    isExternallyManaged,
    parallelGroups,
    pendingRewind?.fromStepIndex,
    steps,
    totalSteps,
  ]);

  const contextMenuPortal = (
    <>
      {contextMenu && (
        <ContextMenu {...contextMenu} onClose={() => setContextMenu(null)} />
      )}
      {childRunDeleteModal}
    </>
  );

  const setPositionModal =
    setPositionIndex !== null
      ? (() => {
          const isRewind = setPositionIndex < currentStep;
          const stepN = setPositionIndex + 1;
          const detail = isRewind
            ? stepN > 1
              ? `Steps ${stepN}–${totalSteps} will reset to pending. Steps 1–${stepN - 1} remain completed.`
              : `All ${totalSteps} steps will reset to pending.`
            : `Steps ${currentStep + 1}–${stepN - 1} will be marked as skipped. Steps ${stepN}–${totalSteps} remain pending.`;
          return (
            <ResetConfirmModal
              isOpen={true}
              title="Set Start Position"
              message={`Start workflow from step ${stepN}?`}
              detail={detail}
              confirmLabel="Set Position"
              onConfirm={handleSetPositionConfirm}
              onCancel={() => setSetPositionIndex(null)}
            />
          );
        })()
      : null;

  const deleteModal =
    pendingDeleteIndices !== null ? (
      <ConfirmDeleteOperationModal
        isOpen={true}
        title={
          pendingDeleteIndices.length > 1
            ? `Delete ${pendingDeleteIndices.length} steps?`
            : "Delete Prompt"
        }
        message={
          pendingDeleteIndices.length > 1
            ? `Delete ${pendingDeleteIndices.length} steps?`
            : `Are you sure you want to delete prompt ${pendingDeleteIndices[0] + 1}?`
        }
        detail="This action cannot be undone."
        onConfirm={handleDeleteConfirm}
        onCancel={() => setPendingDeleteIndices(null)}
      />
    ) : null;

  return {
    openContextMenu,
    handleDeleteSelection,
    handleSetStartPosition,
    contextMenuPortal,
    setPositionModal,
    deleteModal,
  };
}

// ─── usePasteToEndContextMenu ─────────────────────────────────────────────────

interface UsePasteToEndContextMenuOptions {
  isExternallyManaged: boolean;
  externalReadOnlyLabel?: string;
  canPasteStep: boolean;
  executionState: ExecutionState;
  /** Used to compute afterIndex = totalSteps - 1 (end of queue). */
  totalSteps: number;
  /** Inserts an empty step of a kind after a queue index and opens it. */
  onAddStep: (kind: NewStepKind, afterIndex: number) => void;
  /** The preset submenus of **Add step** and the header menu. */
  presetMenu?: AddStepPresetMenu;
}

/**
 * Minimal context menu with a single "Paste Step" item that always inserts at
 * the end of the queue (afterIndex = totalSteps - 1). Designed for right-clicking
 * or long-pressing blank background areas in the step list panels, enabling
 * paste into empty workflows and paste-to-end in existing ones.
 */
export function usePasteToEndContextMenu({
  isExternallyManaged,
  externalReadOnlyLabel,
  canPasteStep,
  executionState,
  totalSteps,
  onAddStep,
  presetMenu,
}: UsePasteToEndContextMenuOptions) {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const openPasteToEndMenu = useCallback(
    (x: number, y: number) => {
      const afterIndex = totalSteps - 1;
      const insertAvailability = getStepInsertAvailability({
        isExternallyManaged,
        externalReadOnlyLabel,
        canPasteStep,
        executionState,
      });

      setContextMenu({
        x,
        y,
        items: [
          buildAddStepSubmenu("Add step", {
            afterIndex,
            ...insertAvailability,
            onAddStep,
            presetMenu,
          }),
          {
            label: "Paste Step",
            icon: "codicon-clippy",
            disabled: insertAvailability.disabled,
            disabledTitle: insertAvailability.disabledTitle,
            onClick: () => {
              void readWorkflowStepFromClipboard()
                .then((clipboardStep) => {
                  sendMessage(MESSAGE_TYPES.INSERT_WORKFLOW_STEP, {
                    afterIndex,
                    step: clipboardStep,
                  });
                })
                .catch(() => {
                  notifyUser(
                    "Clipboard does not contain a workflow step",
                    USER_FEEDBACK_SEVERITY.WARNING
                  );
                });
            },
          },
        ],
      });
    },
    [
      isExternallyManaged,
      externalReadOnlyLabel,
      canPasteStep,
      executionState,
      totalSteps,
      onAddStep,
      presetMenu,
    ]
  );

  /**
   * The header's Add button: the "New … step" rows as a flat menu hanging
   * under the button, adding at the end of the queue.
   */
  const openAddStepMenu = useCallback(
    (x: number, y: number) => {
      const insertAvailability = getStepInsertAvailability({
        isExternallyManaged,
        externalReadOnlyLabel,
        canPasteStep,
        executionState,
      });
      setContextMenu({
        x,
        y,
        label: "Add step",
        items: buildAddStepMenuItems({
          afterIndex: totalSteps - 1,
          ...insertAvailability,
          onAddStep,
          presetMenu,
        }),
      });
    },
    [
      isExternallyManaged,
      externalReadOnlyLabel,
      canPasteStep,
      executionState,
      totalSteps,
      onAddStep,
      presetMenu,
    ]
  );

  const pasteToEndMenuPortal = contextMenu ? (
    <ContextMenu {...contextMenu} onClose={() => setContextMenu(null)} />
  ) : null;

  return { openPasteToEndMenu, openAddStepMenu, pasteToEndMenuPortal };
}
