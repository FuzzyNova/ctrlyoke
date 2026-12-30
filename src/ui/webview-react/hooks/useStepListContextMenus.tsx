import { useShallow } from "zustand/react/shallow";
import { useCallback, useMemo } from "react";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  STEP_STATUS,
} from "@/types/messages";
import { isPromptStep } from "@root/types/CtrlYokeTypes";
import type { OutputAttemptRef } from "@root/types/OutputHistoryTypes";
import { settingsConditionLibrary } from "@root/types/SettingsDefaultConditions";
import { buildWorkflowStepEnabledState } from "@utils/stepEnabledToggle";
import { getExternalReadOnlyLabel } from "@utils/externalRunner";
import { sendMessage } from "@messaging/sendMessage";
import {
  INLINE_PROJECTION_UI_TEXT,
  STEP_LIST_READ_ONLY_LABEL,
} from "@root/types/DashboardConstants";
import { SETTINGS_CATALOG } from "../components/settings/settingsCatalog";
import { isWorkflowRunning } from "../utils/status";
import { useActiveWorkflowExternalOwner } from "./useActiveWorkflowExternalOwner";
import { useFinalStepContextMenu } from "./useFinalStepContextMenu";
import {
  getLatestFinalPassLoopIndex,
  useFinalStepLatestOutput,
} from "./useLatestStepOutput";
import { useIsSystemGeneratedWorkflow } from "./useIsSystemGeneratedWorkflow";
import {
  useIsEditableRunModeFrame,
  useIsInlineProjectionReadOnly,
  useIsViewingRunModeFrame,
} from "./useIsViewingInlineProjection";
import { useIsViewingDeletedWorkflow } from "./useIsViewingDeletedWorkflow";
import { useIsStepListBlocked } from "./useIsStepListBlocked";
import { navigateOutputTo } from "./useStepClickHandler";
import { useAddStep } from "./useAddStep";
import { useAddStepPreset } from "./useAddStepPreset";
import { useAddFavoriteWorkflow } from "./useAddFavoriteWorkflow";
import { useEffectiveStepPresets } from "./useEffectiveStepPresets";
import type { AddStepPresetMenu } from "@utils/addStepMenu";
import { getStepInsertAvailability } from "@utils/stepInsertAvailability";
import {
  usePasteToEndContextMenu,
  useStepContextMenu,
} from "./useStepContextMenu";

interface UseStepListContextMenusOptions {
  /** Closes the full-screen steps overlay (mobile) before a step is added. */
  onRequestClose?: () => void;
}

export function useStepListContextMenus({
  onRequestClose,
}: UseStepListContextMenusOptions = {}) {
  const {
    steps,
    parallelGroups,
    currentStep,
    executionState,
    finalStep,
    finalStepStatus,
    finalStepPhase,
  } = useWorkflowStore(
    useShallow((state) => ({
      steps: state.steps,
      parallelGroups: state.parallelGroups,
      currentStep: state.currentStep,
      executionState: state.executionState,
      finalStep: state.finalStep,
      finalStepStatus: state.finalStepStatus,
      finalStepPhase: state.finalStepPhase,
    }))
  );
  const { pendingRewind, setFinalStepFooterExpanded } = useUiStore(
    useShallow((state) => ({
      pendingRewind: state.pendingRewind,
      setFinalStepFooterExpanded: state.setFinalStepFooterExpanded,
    }))
  );
  const { selectFinalStep, selectPrompt } = useEditorStore();
  const { globalSettings } = useSettingsStore();

  const activeExternalOwner = useActiveWorkflowExternalOwner();
  const isExternallyManaged = activeExternalOwner != null;
  const externalReadOnlyLabel = getExternalReadOnlyLabel(activeExternalOwner);
  // The lineage on screen was deleted while being viewed, or is an internal
  // system lineage (e.g. commit message generation) whose properties are
  // overridden by its owning feature on the next run regardless of what's
  // edited here — either way, nothing here has anywhere meaningful to write to.
  const isViewingDeletedWorkflow = useIsViewingDeletedWorkflow();
  const isSystemGeneratedWorkflow = useIsSystemGeneratedWorkflow();
  // So is an inline workflow whose wrapper step has started in its parent run.
  const isInlineProjectionReadOnly = useIsInlineProjectionReadOnly();
  const isLineageReadOnly =
    isViewingDeletedWorkflow ||
    isSystemGeneratedWorkflow ||
    isInlineProjectionReadOnly;
  // A run-mode frame shows a child run. One the host keeps read-only (a file
  // child) has no edit affordance but stays navigable: selecting a step, the
  // step's **Runs** menu and scrolling must work, so only a deleted/system
  // lineage or a started definition-mode wrapper dims and blocks the whole
  // list. A joined child's frame is editable like a finished top-level run
  // (executed steps locked by `getStepCapabilities`, pending ones free), except
  // that a rewind ("start from here") stays refused inside a child (Q4).
  const isRunModeFrame = useIsViewingRunModeFrame();
  const isEditableRunModeFrame = useIsEditableRunModeFrame();
  const isStepListBlocked = useIsStepListBlocked();
  // Whether a click may select (for the editor). Navigating the output is
  // never gated. Not `isLineageReadOnly`: a read-only child run's steps stay
  // selectable.
  const allowSelection = !isExternallyManaged && !isStepListBlocked;
  // The context menus treat a run-mode frame and a blocked list like an
  // externally managed run: every edit entry is disabled, with a reason.
  const menusReadOnly =
    isExternallyManaged ||
    isStepListBlocked ||
    (isRunModeFrame && !isEditableRunModeFrame);
  const menusReadOnlyLabel =
    isRunModeFrame && !isEditableRunModeFrame
      ? INLINE_PROJECTION_UI_TEXT.RUN_MODE_READ_ONLY_LABEL
      : isStepListBlocked
        ? STEP_LIST_READ_ONLY_LABEL
        : externalReadOnlyLabel;

  const isRunning = isWorkflowRunning(executionState);
  const isPaused = executionState === EXECUTION_STATES.PAUSED;
  const canChangeStartPosition =
    !isExternallyManaged &&
    !isRunning &&
    executionState !== EXECUTION_STATES.CANCELLING &&
    !isLineageReadOnly &&
    !isRunModeFrame;
  const canPasteStep =
    executionState !== EXECUTION_STATES.CANCELLING && !isLineageReadOnly;
  const pendingGroups = useMemo(
    () =>
      parallelGroups
        .filter((group) => group.startIndex >= currentStep)
        .map((group) => ({
          id: group.id,
          start: group.startIndex - currentStep,
          end: group.endIndex - currentStep,
          failFast: group.failFast,
        })),
    [currentStep, parallelGroups]
  );

  const addStep = useAddStep(onRequestClose);
  const { addPreset, addConditionScript, paramsModal } = useAddStepPreset();
  const { favorites, addFavorite, favoriteModal } = useAddFavoriteWorkflow();
  const effectivePresets = useEffectiveStepPresets();
  const workflowConditions = useSettingsStore(
    (s) => s.workflowProperties.conditions
  );
  const conditionLibrary = useMemo(
    () => settingsConditionLibrary(globalSettings.conditionPresets),
    [globalSettings.conditionPresets]
  );
  const manageStepPresets = useCallback(() => {
    // The mobile steps overlay would otherwise cover the drawer.
    onRequestClose?.();
    useUiStore
      .getState()
      .revealGlobalSetting(
        SETTINGS_CATALOG["landmark:definitions.stepPresets"]
      );
  }, [onRequestClose]);
  const presetMenu = useMemo<AddStepPresetMenu>(
    () => ({
      presets: effectivePresets,
      conditions: workflowConditions,
      conditionLibrary,
      onAddPreset: addPreset,
      onAddConditionScript: addConditionScript,
      favorites,
      onAddFavorite: addFavorite,
      onManagePresets: manageStepPresets,
    }),
    [
      effectivePresets,
      workflowConditions,
      conditionLibrary,
      addPreset,
      addConditionScript,
      favorites,
      addFavorite,
      manageStepPresets,
    ]
  );
  const stepContextMenu = useStepContextMenu({
    isExternallyManaged: menusReadOnly,
    externalReadOnlyLabel: menusReadOnlyLabel,
    allowSelection,
    canChangeStartPosition,
    canPasteStep,
    executionState,
    confirmResetOperations: globalSettings.confirmResetOperations,
    confirmDeleteOperations: globalSettings.confirmDeleteOperations,
    totalSteps: steps.length,
    currentStep,
    pendingRewind: pendingRewind ?? undefined,
    parallelGroups,
    pendingGroups,
    onAddStep: addStep,
    presetMenu,
  });

  const pasteToEndContextMenu = usePasteToEndContextMenu({
    isExternallyManaged: menusReadOnly,
    externalReadOnlyLabel: menusReadOnlyLabel,
    canPasteStep,
    executionState,
    totalSteps: steps.length,
    onAddStep: addStep,
    presetMenu,
  });
  const addStepAvailability = getStepInsertAvailability({
    isExternallyManaged: menusReadOnly,
    externalReadOnlyLabel: menusReadOnlyLabel,
    canPasteStep,
    executionState,
  });

  const selectFinalStepForEditor = useCallback(() => {
    if (!allowSelection) return;
    if (finalStep) {
      selectFinalStep(finalStep);
    } else {
      setFinalStepFooterExpanded(true);
      selectPrompt({ kind: FINAL_STEP_PHASES.FINAL_STEP }, { prompt: "" });
    }
  }, [
    allowSelection,
    finalStep,
    selectFinalStep,
    setFinalStepFooterExpanded,
    selectPrompt,
  ]);

  /** A click on one pass, or on one attempt of it. */
  const handleFinalPassSelect = useCallback(
    (loopIndex: number, attempt?: OutputAttemptRef) => {
      selectFinalStepForEditor();
      navigateOutputTo(
        { kind: FINAL_STEP_PHASES.FINAL_STEP, index: loopIndex },
        attempt
      );
    },
    [selectFinalStepForEditor]
  );

  /** A click on the final step itself: its newest pass with output. */
  const handleFinalStepSelect = useCallback(() => {
    const loopIndex = finalStep ? getLatestFinalPassLoopIndex() : undefined;
    if (loopIndex === undefined) {
      selectFinalStepForEditor();
    } else {
      handleFinalPassSelect(loopIndex);
    }
  }, [finalStep, selectFinalStepForEditor, handleFinalPassSelect]);

  const handleToggleFinalStepEnabled = useCallback(() => {
    if (isExternallyManaged || isLineageReadOnly || !finalStep) return;
    const enabling = finalStep.enabled === false;
    sendMessage(MESSAGE_TYPES.UPDATE_FINAL_PROMPT, {
      finalStep: buildWorkflowStepEnabledState(finalStep, enabling),
      ...(enabling ? { clearProperties: ["enabled"] } : {}),
    });
  }, [isExternallyManaged, isLineageReadOnly, finalStep]);

  const finalStepIsReadOnly =
    isExternallyManaged ||
    isLineageReadOnly ||
    (finalStepPhase === FINAL_STEP_PHASES.FINAL_STEP &&
      finalStepStatus === STEP_STATUS.RUNNING);
  const finalStepLatestOutput = useFinalStepLatestOutput();
  const finalStepContextMenu = useFinalStepContextMenu({
    finalStep,
    isReadOnly: finalStepIsReadOnly,
    isDisabled: finalStep?.enabled === false,
    onToggleEnabled: handleToggleFinalStepEnabled,
    latestOutput: finalStepLatestOutput,
    runtimeMeta:
      finalStep && isPromptStep(finalStep) ? finalStep._runtime : undefined,
    status: finalStepStatus,
    phase: finalStepPhase,
  });

  return {
    isExternallyManaged,
    externalReadOnlyLabel,
    isViewingDeletedWorkflow,
    isSystemGeneratedWorkflow,
    isLineageReadOnly,
    isStepListBlocked,
    allowSelection,
    isRunning,
    isPaused,
    canChangeStartPosition,
    canPasteStep,
    addStepAvailability,
    pendingGroups,
    stepContextMenu,
    // The params form and the favorite copy confirmation ride with the blank-area menu's portal: every consumer
    // already renders it, and both menus share this one hook instance.
    pasteToEndContextMenu: {
      ...pasteToEndContextMenu,
      pasteToEndMenuPortal: (
        <>
          {pasteToEndContextMenu.pasteToEndMenuPortal}
          {paramsModal}
          {favoriteModal}
        </>
      ),
    },
    handleFinalStepSelect,
    handleFinalPassSelect,
    handleToggleFinalStepEnabled,
    finalStepIsReadOnly,
    finalStepLatestOutput,
    finalStepContextMenu,
  };
}
