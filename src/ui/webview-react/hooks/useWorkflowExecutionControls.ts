import { useCallback, useMemo, useState } from "react";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import {
  useIsPauseRequested,
  usePauseRequestStore,
} from "@store/pauseRequestStore";
import { MESSAGE_TYPES, RUNNER_IDS } from "../types/messages";
import { sendMessage } from "@messaging/sendMessage";
import { useIsViewingDeletedWorkflow } from "@hooks/useIsViewingDeletedWorkflow";
import { useIsSystemGeneratedWorkflow } from "@hooks/useIsSystemGeneratedWorkflow";
import {
  useIsInlineProjectionReadOnly,
  useIsViewingInlineProjection,
} from "@hooks/useIsViewingInlineProjection";
import { useIsDisplayedWorkflowFavorite } from "@hooks/useIsDisplayedWorkflowFavorite";
import { useIsViewedRunUnstarted } from "@hooks/useIsViewedRunUnstarted";
import {
  useChildRunTestSlot,
  useInlineTestRunControls,
} from "@hooks/useInlineTestRunControls";
import { getExternalRunnerLabel } from "@utils/externalRunner";
import {
  getWorkflowExecutionControls,
  type WorkflowExecutionControlAction,
} from "@utils/status";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { isLineageViewAddress } from "@root/utils/WorkflowViewAddress";
import {
  WORKFLOW_EXECUTION_CONTROL_ACTIONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  shouldConfirmRerun,
} from "@root/types/DashboardConstants";

type ExecutionControls = ReturnType<typeof getWorkflowExecutionControls>;
type ExecutionSlot = ExecutionControls["slot1"];

/** One Run / Pause / Stop button, already gated and titled for the view. */
export interface WorkflowExecutionSlotModel {
  slot: ExecutionSlot;
  enabled: boolean;
  title: string;
}

/**
 * Everything the Run / Pause / Stop group needs, in one place so the header
 * (medium and wide layouts) and the narrow layout's footer drive the exact
 * same actions. `WorkflowExecutionControls` renders it.
 */
export interface WorkflowExecutionControlsModel {
  slots: [
    WorkflowExecutionSlotModel,
    WorkflowExecutionSlotModel,
    WorkflowExecutionSlotModel,
  ];
  /** Slot 2's icon pulses while a pause is pending. */
  isPausing: boolean;
  onSlotClick: (index: 0 | 1 | 2) => void;
  rerunConfirmOpen: boolean;
  confirmRerun: () => void;
  cancelRerun: () => void;
  /** The raw controls, for state readers (undo gating, the pausing banner). */
  controls: ExecutionControls;
  /** Runs a raw slot action on the viewed workflow (the pausing banner's Cancel). */
  handleSlotAction: (action: WorkflowExecutionControlAction) => void;
  /** Posts an action addressed to the viewed run with its revisions. */
  postViewedRunAction: (type: string) => void;
  /** Any non-local runner owns the live files, so the dashboard is read-only. */
  isExternallyManaged: boolean;
  /** Deleted, system-generated, or a started inline projection. */
  isLineageReadOnly: boolean;
  isViewingDeletedWorkflow: boolean;
  isSystemGeneratedWorkflow: boolean;
}

/**
 * Builds the workflow's Run / Pause / Stop controls for the viewed workflow:
 * which action each slot offers, whether it is enabled, its tooltip, and the
 * handlers (including the Re-run confirmation).
 */
export function useWorkflowExecutionControls(): WorkflowExecutionControlsModel {
  const { fileName, executionState } = useWorkflowStore();
  const hasSteps = useWorkflowStore((s) => s.steps.length > 0);
  const hasFinalStep = useWorkflowStore((s) => s.finalStep !== null);
  const viewedRunUnstarted = useIsViewedRunUnstarted();
  const {
    loadedWorkflows,
    activeWorkflowId,
    displayedViewAddress,
    executionRunRef,
    runSummaries,
    displayedDefinitionRevision,
    displayedDescriptorRevision,
    pendingRewind,
  } = useUiStore();
  const workflowExternalRootsApprovalRequired = useSettingsStore(
    (state) => state.workflowExternalRootsApprovalRequired
  );
  const rerunConfirmationMode = useSettingsStore(
    (state) => state.globalSettings.confirmRerunOperations
  );
  const isDisplayedFavorite = useIsDisplayedWorkflowFavorite();
  const isInlineProjectionOpen = useIsViewingInlineProjection();
  const testRunControls = useInlineTestRunControls();
  // On a sub-workflow's child run the Run slot is Test run, never Re-run.
  const childRunTestSlot = useChildRunTestSlot();
  const [rerunConfirmOpen, setRerunConfirmOpen] = useState(false);

  const activeWorkflow = loadedWorkflows.find(
    (workflow) => workflow.id === activeWorkflowId
  );
  const externalOwner = activeWorkflow?.externalOwner;
  const isExternallyManaged = externalOwner != null;
  const externalManagementLabel = getExternalRunnerLabel(externalOwner);
  // The lineage on screen was deleted (from history) while being viewed — its
  // backing files are gone, so every workflow-mutating control is locked.
  const isViewingDeletedWorkflow = useIsViewingDeletedWorkflow();
  // An internal system lineage (e.g. commit message generation) has its
  // settings overridden by its owning feature on every real run, so re-running
  // it from the dashboard would bypass those overrides: same lockdown.
  const isSystemGeneratedWorkflow = useIsSystemGeneratedWorkflow();
  // An inline workflow whose wrapper step has started is read-only too.
  const isInlineProjectionReadOnly = useIsInlineProjectionReadOnly();
  const isLineageReadOnly =
    isViewingDeletedWorkflow ||
    isSystemGeneratedWorkflow ||
    isInlineProjectionReadOnly;

  const executionRunSummary = executionRunRef
    ? runSummaries.find((summary) => summary.runRef === executionRunRef)
    : undefined;
  // `runSummaries` is a snapshot frozen at the last RUN_VIEW_LOADED, so its
  // executionState goes stale the moment the executing run transitions
  // (running → pausing → paused). loadedWorkflows mirrors every *active*
  // workflow and is kept current, so it is the live source for the executing
  // run's state; the snapshot is only the fallback.
  const liveExecutionRunState = loadedWorkflows.find((workflow) =>
    executionRunRef
      ? workflow.runRef === executionRunRef
      : workflow.id === activeWorkflowId
  )?.executionState;
  const executionRunAddress = useMemo<Extract<
    WorkflowViewAddress,
    { kind: "run" }
  > | null>(() => {
    // WORKFLOW_ADDED is the first authoritative runtime identity update when a
    // completed run is reopened by appending another prompt. At that instant
    // executionRunRef may still be null because the previous terminal state
    // cleared it, but the visible Pause/Stop controls are already active. Use
    // the active workflow summary first so those controls never become no-ops.
    if (activeWorkflow?.workflowKey && activeWorkflow.runRef) {
      return {
        workflowKey: activeWorkflow.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: activeWorkflow.runRef,
      };
    }
    if (!executionRunRef || !displayedViewAddress) return null;
    return {
      workflowKey: displayedViewAddress.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: executionRunRef as Extract<
        WorkflowViewAddress,
        { kind: "run" }
      >["runRef"],
    };
  }, [activeWorkflow, displayedViewAddress, executionRunRef]);
  // A clicked Pause renders as PAUSING until the extension's state update is
  // applied, which can trail the click badly on a busy dashboard.
  const pauseRequested = useIsPauseRequested(executionRunAddress);
  const controls = getWorkflowExecutionControls({
    viewedExecutionState: executionState,
    // An inline projection offers no execution controls (it is not a draft or run).
    viewedKind:
      displayedViewAddress && isLineageViewAddress(displayedViewAddress)
        ? displayedViewAddress.kind
        : null,
    hasFile: fileName !== null,
    // A workflow can begin with its final step, which may append its first
    // queue steps. Keep the execution gate open for that final-step-only
    // workflow shape.
    hasSteps: hasSteps || hasFinalStep,
    pendingRewind: pendingRewind !== null,
    executionRunState:
      liveExecutionRunState ?? executionRunSummary?.executionState,
    executionRunLabel: executionRunSummary
      ? `run ${executionRunSummary.runId}`
      : executionRunRef
        ? "the executing run"
        : null,
    // Seeding a run and executing it are separate operations, so a run can sit
    // here having executed nothing at all. Offer Run for it rather than
    // Re-run, which would fork yet another empty run.
    viewedRunUnstarted,
    pauseRequested,
  });

  const handleStopExternallyManagedRun = useCallback(() => {
    if (!activeWorkflowId) return;
    sendMessage(
      externalOwner?.runner === RUNNER_IDS.VSCODE
        ? MESSAGE_TYPES.STOP_VSCODE_RUN
        : MESSAGE_TYPES.STOP_CLI_RUN,
      { workflowId: activeWorkflowId }
    );
  }, [activeWorkflowId, externalOwner]);

  const postViewedRunAction = useCallback(
    (type: string) => {
      if (
        displayedViewAddress?.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
        displayedDefinitionRevision === null ||
        displayedDescriptorRevision === null
      ) {
        return;
      }
      sendMessage(type, {
        address: displayedViewAddress,
        expectedDefinitionRevision: displayedDefinitionRevision,
        expectedDescriptorRevision: displayedDescriptorRevision,
      });
    },
    [
      displayedDefinitionRevision,
      displayedDescriptorRevision,
      displayedViewAddress,
    ]
  );

  const handleSlotAction = useCallback(
    (action: WorkflowExecutionControlAction) => {
      if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.RUN_DRAFT) {
        if (
          displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT &&
          displayedDefinitionRevision !== null &&
          displayedDescriptorRevision !== null
        ) {
          sendMessage(MESSAGE_TYPES.EXECUTE_DRAFT, {
            address: displayedViewAddress,
            expectedDefinitionRevision: displayedDefinitionRevision,
            expectedDescriptorRevision: displayedDescriptorRevision,
          });
        }
      } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.RERUN) {
        if (shouldConfirmRerun(rerunConfirmationMode, isDisplayedFavorite)) {
          setRerunConfirmOpen(true);
        } else {
          postViewedRunAction(MESSAGE_TYPES.SEED_NEW_RUN);
        }
      } else if (
        action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.CONTINUE ||
        action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.START_RUN
      ) {
        // Starting a never-executed run *is* a continuation from its own step 0:
        // the run directory, working file, and timeline already exist, so the
        // backend only has to bind and execute what is on disk.
        postViewedRunAction(MESSAGE_TYPES.CONTINUE_RUN);
      } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.RESTART) {
        postViewedRunAction(MESSAGE_TYPES.START_NEW_RUN_INSTEAD);
      } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.RESUME) {
        if (executionRunAddress) {
          sendMessage(MESSAGE_TYPES.RESUME_RUN, {
            address: executionRunAddress,
          });
        } else {
          postViewedRunAction(MESSAGE_TYPES.CONTINUE_RUN);
        }
      } else if (executionRunAddress) {
        if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.PAUSE) {
          usePauseRequestStore.getState().requestPause(executionRunAddress);
        } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.CANCEL_PAUSE) {
          usePauseRequestStore.getState().cancelPause(executionRunAddress);
        } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.STOP) {
          sendMessage(MESSAGE_TYPES.STOP_RUN, { address: executionRunAddress });
        }
      }
    },
    [
      displayedDefinitionRevision,
      displayedDescriptorRevision,
      displayedViewAddress,
      executionRunAddress,
      isDisplayedFavorite,
      postViewedRunAction,
      rerunConfirmationMode,
    ]
  );

  const confirmRerun = useCallback(() => {
    setRerunConfirmOpen(false);
    postViewedRunAction(MESSAGE_TYPES.SEED_NEW_RUN);
  }, [postViewedRunAction]);

  const cancelRerun = useCallback(() => {
    setRerunConfirmOpen(false);
  }, []);

  // Inside an inline workflow the same three slots drive its Test run: Run
  // starts one (debug-alt), Pause/Resume and Stop act on the active one. The
  // parent's external owner, lock and root approval do not apply to it.
  const { slot1, slot2, slot3, isPausing } = controls;
  const slotSource = isInlineProjectionOpen
    ? testRunControls
    : childRunTestSlot
      ? {
          slot1: childRunTestSlot.slot,
          slot2,
          slot3,
          isPausing,
          onAction: (action: WorkflowExecutionControlAction) =>
            action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.TEST_RUN
              ? childRunTestSlot.launch()
              : handleSlotAction(action),
        }
      : { slot1, slot2, slot3, isPausing, onAction: handleSlotAction };
  const parentGated = !isInlineProjectionOpen;
  const blockedByExternal = parentGated && isExternallyManaged;
  const blockedByLock = parentGated && isLineageReadOnly;
  const parentTitle = (slotTitle: string): string =>
    !parentGated
      ? slotTitle
      : externalManagementLabel
        ? `Workflow is running via ${externalManagementLabel}`
        : isViewingDeletedWorkflow
          ? "This workflow has been deleted"
          : isSystemGeneratedWorkflow
            ? "Managed automatically by commit message generation"
            : slotTitle;

  const slot1Enabled =
    slotSource.slot1.enabled &&
    !blockedByExternal &&
    !blockedByLock &&
    !(parentGated && workflowExternalRootsApprovalRequired);
  const slot2Enabled =
    slotSource.slot2.enabled && !blockedByExternal && !blockedByLock;
  // Stop stays live for an externally managed run: it stops that runner.
  const slot3Enabled =
    (slotSource.slot3.enabled || blockedByExternal) && !blockedByLock;

  const onSlotClick = (index: 0 | 1 | 2) => {
    if (index === 0) {
      if (slot1Enabled) slotSource.onAction(slotSource.slot1.action);
    } else if (index === 1) {
      if (slot2Enabled) slotSource.onAction(slotSource.slot2.action);
    } else if (slot3Enabled) {
      if (blockedByExternal) handleStopExternallyManagedRun();
      else slotSource.onAction(slotSource.slot3.action);
    }
  };

  return {
    slots: [
      {
        slot: slotSource.slot1,
        enabled: slot1Enabled,
        title: parentTitle(
          parentGated && workflowExternalRootsApprovalRequired
            ? "Approve requested external file roots before running"
            : slotSource.slot1.title
        ),
      },
      {
        slot: slotSource.slot2,
        enabled: slot2Enabled,
        title: parentTitle(slotSource.slot2.title),
      },
      {
        slot: slotSource.slot3,
        enabled: slot3Enabled,
        title: blockedByExternal
          ? externalOwner?.runner === RUNNER_IDS.CLI
            ? "Stop CLI run"
            : "Stop run in another ctrlyoke window"
          : parentTitle(slotSource.slot3.title),
      },
    ],
    isPausing: slotSource.isPausing,
    onSlotClick,
    rerunConfirmOpen,
    confirmRerun,
    cancelRerun,
    controls,
    handleSlotAction,
    postViewedRunAction,
    isExternallyManaged,
    isLineageReadOnly,
    isViewingDeletedWorkflow,
    isSystemGeneratedWorkflow,
  };
}
