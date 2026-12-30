import { useState, useCallback } from "react";
import {
  ContextMenu,
  type ContextMenuState,
} from "../components/shared/ContextMenu";
import type { WorkflowStep, CliOutput } from "@store/workflowStore";
import {
  getStepSessionDetails,
  type StepRuntimeMetaSnapshot,
} from "@utils/stepMetadataClipboard";
import { useSteerTargets } from "@hooks/useSteerTargets";
import { useEditorStore } from "@store/editorStore";
import {
  findFinalStepSteerTarget,
  getSteerDraftDisabledReason,
} from "@utils/steerTargets";
import {
  buildLiveStepControlMenuItems,
  buildReplyToStepMenuItem,
  buildStepCopyMenuItems,
  buildStepOutputFilterMenuItems,
  getPresentFinalStepTargetKeys,
  getPresentOutputTargetKeys,
} from "@utils/stepContextMenuItems";
import { useUiStore } from "@store/uiStore";
import { useSaveStepPresetStore } from "@store/saveStepPresetStore";
import { useWorkflowStore } from "@store/workflowStore";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { getTargetKey } from "@utils/outputProjection";
import {
  FINAL_STEP_PHASES,
  STEP_STATUS,
  type FinalStepPhase,
  type StepStatus,
} from "@/types/messages";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import { useFinalStepLatestPrompt } from "@hooks/useLatestStepOutput";
import { getEditableLinkedPreset } from "./useLinkedPreset";
import { useSubWorkflowStepMenuItems } from "@hooks/useSubWorkflowStepMenuItems";
import {
  STEP_KEY_FORMAT,
  STEP_LIST_READ_ONLY_LABEL,
} from "@root/types/DashboardConstants";
import { useIsStepListBlocked } from "@hooks/useIsStepListBlocked";

const SHELL_WORKFLOW_ID = "_shell";
const EMPTY_TARGET_KEYS: readonly string[] = [];
const EMPTY_ORDERED_ENTRIES: readonly OrderedHistoryEntry[] = [];

interface UseFinalStepContextMenuOptions {
  finalStep: WorkflowStep | null | undefined;
  isReadOnly: boolean;
  isDisabled: boolean;
  onToggleEnabled: () => void;
  /** Latest CLI output for the final step, used to build the Copy Metadata text. */
  latestOutput?: CliOutput | null;
  latestPrompt?: string;
  /** Cached runtime metadata (session ID, elapsed, context window). */
  runtimeMeta?: StepRuntimeMetaSnapshot;
  status?: StepStatus | null;
  phase?: FinalStepPhase | null;
}

export function useFinalStepContextMenu({
  finalStep,
  isReadOnly,
  isDisabled,
  onToggleEnabled,
  latestOutput,
  latestPrompt,
  runtimeMeta,
  status,
  phase,
}: UseFinalStepContextMenuOptions) {
  const displayedViewAddress = useUiStore((s) => s.displayedViewAddress);
  const activeWorkflowId = useUiStore((s) => s.activeWorkflowId);
  const steerTargets = useSteerTargets(activeWorkflowId);
  const isExternallyManaged = useUiStore((s) =>
    s.loadedWorkflows.some(
      (workflow) =>
        workflow.id === s.activeWorkflowId && !!workflow.externalOwner
    )
  );
  const outputFilters = useUiStore((s) => s.outputFilters);
  const setOutputTargetsHidden = useUiStore((s) => s.setOutputTargetsHidden);
  const soloOutputTargets = useUiStore((s) => s.soloOutputTargets);
  const isViewingHistory = useUiStore((s) => s.isViewingHistory);
  const finalStepLoopCount = useWorkflowStore((s) => s.finalStepLoopCount);
  const currentLatestPrompt = useFinalStepLatestPrompt();
  const liveContextWindow = useWorkflowStore(
    (s) => s.liveFinalStepContextWindow[s.finalStepLoopCount]
  );
  const outputFilterWorkflowKey = displayedViewAddress
    ? workflowViewAddressKey(displayedViewAddress)
    : SHELL_WORKFLOW_ID;
  const hiddenOutputKeys =
    outputFilters[outputFilterWorkflowKey]?.hiddenTargetKeys ??
    EMPTY_TARGET_KEYS;
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const { buildSubWorkflowMenuItems, childRunDeleteModal } =
    useSubWorkflowStepMenuItems();
  const isStepListBlocked = useIsStepListBlocked();

  const openFinalStepContextMenu = useCallback(
    (x: number, y: number) => {
      const workflowState = useWorkflowStore.getState();
      const outputEntries = isViewingHistory
        ? (workflowState.historyOutputs?.orderedEntries ??
          EMPTY_ORDERED_ENTRIES)
        : workflowState.liveOrderedEntries;
      const presentOutputTargetKeys = getPresentOutputTargetKeys(outputEntries);
      const presentFinalStepTargetKeys =
        getPresentFinalStepTargetKeys(outputEntries);
      const hasFinalStep = !!finalStep;
      const isRunningFinalStep =
        status === STEP_STATUS.RUNNING &&
        phase === FINAL_STEP_PHASES.FINAL_STEP;
      const finalTarget = findFinalStepSteerTarget(steerTargets);
      const copyItems = finalStep
        ? buildStepCopyMenuItems({
            step: finalStep,
            isFinalStep: true,
            latestOutput,
            latestPrompt: latestPrompt ?? currentLatestPrompt,
            runtimeMeta,
            isCurrent: isRunningFinalStep,
            liveContextWindow,
          })
        : [];
      // The final step card stands for the final step as a whole, so its
      // filter actions cover every loop it has run. Per-loop control lives on
      // the minimap, where each loop is its own marker. `finalStepLoopCount`
      // is only a fallback for a final step with no output yet: once a loop
      // appends queue work it names the *next* loop, which has no output.
      const finalStepTargetKeys =
        presentFinalStepTargetKeys.length > 0
          ? presentFinalStepTargetKeys
          : [
              getTargetKey({
                kind: FINAL_STEP_PHASES.FINAL_STEP,
                index: finalStepLoopCount,
              }),
            ];
      const allPresentTargetKeys = [
        ...new Set([...presentOutputTargetKeys, ...finalStepTargetKeys]),
      ];
      const hidden = finalStepTargetKeys.every((key) =>
        hiddenOutputKeys.includes(key)
      );
      const filterItems = finalStep
        ? buildStepOutputFilterMenuItems({
            hidden,
            soloLabel: "Show only final step output",
            onToggle: () =>
              setOutputTargetsHidden(
                outputFilterWorkflowKey,
                finalStepTargetKeys,
                !hidden
              ),
            onSolo: () =>
              soloOutputTargets(
                outputFilterWorkflowKey,
                finalStepTargetKeys,
                allPresentTargetKeys
              ),
          })
        : [];

      setContextMenu({
        x,
        y,
        items: [
          ...buildSubWorkflowMenuItems(
            finalStep,
            status,
            STEP_KEY_FORMAT.FINAL_STEP
          ),
          ...copyItems,
          ...(copyItems.length > 0 ? [{ type: "divider" as const }] : []),
          ...(finalStep
            ? [
                buildReplyToStepMenuItem({
                  step: finalStep,
                  ...getStepSessionDetails(
                    finalStep,
                    latestOutput,
                    runtimeMeta
                  ),
                  sourceLabel: "Final step",
                }),
                ...buildLiveStepControlMenuItems({
                  workflowId: activeWorkflowId,
                  stepIndex:
                    finalTarget?.stepIndex ?? -(finalStepLoopCount + 1),
                  isRunning: isRunningFinalStep,
                  target: finalTarget,
                  draftDisabledReason: getSteerDraftDisabledReason({
                    ...useEditorStore.getState(),
                    isExternallyManaged,
                  }),
                  isExternallyManaged,
                }),
                { type: "divider" as const },
              ]
            : []),
          ...filterItems,
          ...(filterItems.length > 0 ? [{ type: "divider" as const }] : []),
          ...(finalStep &&
          !isStepListBlocked &&
          !isExternallyManaged &&
          getEditableLinkedPreset(finalStep)
            ? [
                {
                  label: "Edit Preset…",
                  icon: "codicon-edit",
                  disabled: false,
                  onClick: () => getEditableLinkedPreset(finalStep)?.open(),
                },
              ]
            : []),
          ...(finalStep
            ? [
                {
                  label: "Save as Preset…",
                  icon: "codicon-save-as",
                  disabled: isStepListBlocked,
                  disabledTitle: isStepListBlocked
                    ? STEP_LIST_READ_ONLY_LABEL
                    : undefined,
                  onClick: () =>
                    useSaveStepPresetStore.getState().open(finalStep),
                },
              ]
            : []),
          {
            label: isDisabled ? "Enable final step" : "Disable final step",
            icon: isDisabled ? "codicon-check" : "codicon-circle-slash",
            disabled: !hasFinalStep || isReadOnly,
            disabledTitle: !hasFinalStep
              ? "No final step configured"
              : isStepListBlocked
                ? STEP_LIST_READ_ONLY_LABEL
                : "Cannot change while final step is running",
            onClick: onToggleEnabled,
          },
        ],
      });
    },
    [
      finalStep,
      isDisabled,
      isReadOnly,
      onToggleEnabled,
      latestOutput,
      latestPrompt,
      currentLatestPrompt,
      runtimeMeta,
      liveContextWindow,
      phase,
      status,
      finalStepLoopCount,
      hiddenOutputKeys,
      outputFilterWorkflowKey,
      setOutputTargetsHidden,
      soloOutputTargets,
      activeWorkflowId,
      steerTargets,
      isExternallyManaged,
      isViewingHistory,
      isStepListBlocked,
      buildSubWorkflowMenuItems,
    ]
  );

  const finalStepContextMenuPortal = (
    <>
      {contextMenu && (
        <ContextMenu {...contextMenu} onClose={() => setContextMenu(null)} />
      )}
      {childRunDeleteModal}
    </>
  );

  return { openFinalStepContextMenu, finalStepContextMenuPortal };
}
