import { useCallback, useEffect } from "react";
import {
  EXECUTION_STATES,
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  MESSAGE_TYPES,
  WORKFLOW_EXECUTION_CONTROL_ACTIONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type WorkflowExecutionControlAction,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useIsViewingDeletedWorkflow } from "@hooks/useIsViewingDeletedWorkflow";
import {
  useIsEditableRunModeFrame,
  useIsRootRunExecuting,
} from "@hooks/useIsViewingInlineProjection";
import { isQueuedChildWork } from "@root/utils/StepStatusDerivation";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import {
  useIsPauseRequested,
  usePauseRequestStore,
} from "@store/pauseRequestStore";
import { sendMessage } from "@messaging/sendMessage";
import {
  executionActiveTitle,
  getWorkflowExecutionControls,
  isWorkflowActive,
  type WorkflowExecutionControlsState,
} from "@utils/status";
import {
  topInlineFrame,
  topInlineFrameMode,
  workflowRunAddress,
  workflowViewAddressKey,
} from "@utils/viewAddress";

/**
 * Why Test run cannot start now, or null when it can. The host re-checks every
 * one of these (it tests only what the parent has committed, at the revision
 * sent), so this only keeps the dashboard from offering what would be refused.
 * A read-only frame (its wrapper has started, or it shows a child run) does
 * not disable it: a Test run runs in its own lineage and never touches the
 * parent run.
 */
export function useTestRunDisabledReason(): string | null {
  const top = useUiStore((s) => topInlineFrame(s));
  const commitFailed = useUiStore((s) => s.inlineCommitFailure !== null);
  const switching = useUiStore((s) => s.pendingRunViewRequestId !== null);
  const revision = useUiStore((s) => s.displayedDefinitionRevision);
  const launching = useInlineTestRunStore((s) => s.launching);
  // The workflow it belongs to was deleted: there is nothing to test from.
  const deleted = useIsViewingDeletedWorkflow();
  if (deleted) return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_DELETED;
  if (!top || !top.committed || !top.address || revision === null) {
    return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_UNCOMMITTED;
  }
  // A refused commit leaves the parent behind the editor until the host's reload lands.
  if (commitFailed || switching) {
    return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_IN_FLIGHT;
  }
  if (launching) return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_STARTING;
  return null;
}

/** Start a Test run of the open inline workflow, at the revision the parent has committed. */
function launchTestRun(): void {
  const ui = useUiStore.getState();
  const top = topInlineFrame(ui);
  const address = top?.address;
  const revision = ui.displayedDefinitionRevision;
  if (!top || !address || address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
    return;
  }
  if (!top.committed || revision === null) return;
  useInlineTestRunStore.getState().launch(
    { address, expectedDefinitionRevision: revision },
    ui.inlineFrames.map((frame) => frame.label)
  );
}

export interface InlineTestRunControls extends Pick<
  WorkflowExecutionControlsState,
  "slot1" | "slot2" | "slot3" | "isPausing"
> {
  /** Test run has nothing to test here (a file child shown from its run, until phase 5). */
  slot1Hidden?: boolean;
  onAction: (action: WorkflowExecutionControlAction) => void;
}

/**
 * The header's Run / Pause / Stop slots inside an inline workflow. Run starts
 * a Test run of it (the debug-alt icon); Pause, Resume and Stop act on that
 * path's active Test run, with the same states and wording as the ordinary
 * controls (`getWorkflowExecutionControls`). A path has one Test lineage, which
 * the path's Test run list names; its live state comes from the loaded
 * workflows, which every active run reports to.
 */
export function useInlineTestRunControls(): InlineTestRunControls {
  const address = useUiStore((s) => {
    const viewed = s.displayedViewAddress;
    return viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ? viewed : null;
  });
  const pathKey = address ? workflowViewAddressKey(address) : null;
  const list = useInlineTestRunStore((s) =>
    pathKey ? s.runLists[pathKey] : undefined
  );
  const hasList = list !== undefined;

  // Learn which lineage holds this path's Test runs.
  useEffect(() => {
    if (address && !hasList) {
      useInlineTestRunStore.getState().requestRuns(address);
    }
    // `address` is rebuilt per render; the path key is its identity.
  }, [pathKey, hasList]);

  const testLineageKey =
    list?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED
      ? list.workflowKey
      : undefined;
  const active = useUiStore((s) =>
    testLineageKey
      ? s.loadedWorkflows.find(
          (workflow) =>
            workflow.workflowKey === testLineageKey &&
            workflow.runRef !== undefined &&
            isWorkflowActive(workflow.executionState)
        )
      : undefined
  );
  const activeAddress = active ? workflowRunAddress(active) : null;
  const pauseRequested = useIsPauseRequested(activeAddress);
  const disabledReason = useTestRunDisabledReason();
  // A run-mode frame bound to its live child: Stop acts on that child, not on
  // a Test run, and the frame's own execution state drives it.
  const childStopAddress = useUiStore((s) => {
    const top = topInlineFrame(s);
    return topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN &&
      s.shownRunBoundLive &&
      top?.address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ? top.address
      : null;
  });
  // Legacy file children have no recorded copy to test.
  const fileChildRun = useUiStore((s) => {
    const top = topInlineFrame(s);
    return (
      top?.fileChild === true &&
      top.fileCopy !== true &&
      topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN
    );
  });
  const childExecutionState = useWorkflowStore((s) => s.executionState);
  const childLive =
    childStopAddress !== null && isWorkflowActive(childExecutionState);
  // A joined child shown in an editable run-mode frame can be continued
  // directly (design §7.2, §8.3) once it stopped or failed, or when it
  // completed with a queued follow-up still pending. The host refuses it
  // while the root executes, so the slot disables then.
  const editableRunMode = useIsEditableRunModeFrame();
  const frameAddress = useUiStore((s) => {
    const top = topInlineFrame(s);
    return top?.address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ? top.address
      : null;
  });
  const continuableAddress = editableRunMode ? frameAddress : null;
  const hasPendingStep = useWorkflowStore((s) =>
    s.steps.some(isQueuedChildWork)
  );
  const rootExecuting = useIsRootRunExecuting();
  const continuable =
    continuableAddress !== null &&
    (childExecutionState === EXECUTION_STATES.STOPPED ||
      childExecutionState === EXECUTION_STATES.ERROR ||
      (childExecutionState === EXECUTION_STATES.COMPLETED && hasPendingStep));

  const onAction = useCallback(
    (action: WorkflowExecutionControlAction) => {
      if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.TEST_RUN) {
        launchTestRun();
        return;
      }
      if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.CONTINUE) {
        const revision = useUiStore.getState().displayedDefinitionRevision;
        if (continuableAddress && revision !== null) {
          sendMessage(MESSAGE_TYPES.CONTINUE_CHILD_RUN, {
            address: continuableAddress,
            expectedDefinitionRevision: revision,
          });
        }
        return;
      }
      if (childLive) {
        if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.STOP) {
          sendMessage(MESSAGE_TYPES.STOP_CHILD_RUN, {
            address: childStopAddress,
          });
        }
        return;
      }
      if (!activeAddress) return;
      if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.PAUSE) {
        usePauseRequestStore.getState().requestPause(activeAddress);
      } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.CANCEL_PAUSE) {
        usePauseRequestStore.getState().cancelPause(activeAddress);
      } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.RESUME) {
        sendMessage(MESSAGE_TYPES.RESUME_RUN, { address: activeAddress });
      } else if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.STOP) {
        sendMessage(MESSAGE_TYPES.STOP_RUN, { address: activeAddress });
      }
    },
    [activeAddress, childLive, childStopAddress, continuableAddress]
  );

  const testRunSlot = (enabled: boolean, title: string) => ({
    action: enabled
      ? WORKFLOW_EXECUTION_CONTROL_ACTIONS.TEST_RUN
      : WORKFLOW_EXECUTION_CONTROL_ACTIONS.NONE,
    label: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
    icon: `codicon-${INLINE_TEST_RUN_ICON}`,
    enabled,
    title,
  });

  if (childLive) {
    const controls = getWorkflowExecutionControls({
      viewedExecutionState: childExecutionState,
      viewedKind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      hasFile: true,
      hasSteps: true,
      pendingRewind: false,
      executionRunLabel: INLINE_PROJECTION_UI_TEXT.STOP_CHILD_RUN_TARGET,
      pauseRequested: false,
    });
    return {
      slot1: testRunSlot(
        disabledReason === null && !fileChildRun,
        disabledReason ?? INLINE_PROJECTION_UI_TEXT.TEST_RUN_TOOLTIP
      ),
      slot1Hidden: fileChildRun,
      slot2: {
        ...controls.slot2,
        action: WORKFLOW_EXECUTION_CONTROL_ACTIONS.NONE,
        enabled: false,
        title: INLINE_PROJECTION_UI_TEXT.CHILD_RUN_NO_PAUSE,
      },
      slot3: controls.slot3,
      isPausing: false,
      onAction,
    };
  }

  if (active) {
    const controls = getWorkflowExecutionControls({
      viewedExecutionState: active.executionState,
      viewedKind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      hasFile: true,
      hasSteps: true,
      pendingRewind: false,
      executionRunLabel: INLINE_PROJECTION_UI_TEXT.TEST_RUN_TARGET,
      pauseRequested,
    });
    return {
      slot1: testRunSlot(
        false,
        INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_LIVE
      ),
      slot2: controls.slot2,
      slot3: controls.slot3,
      isPausing: controls.isPausing,
      onAction,
    };
  }

  const idle = getWorkflowExecutionControls({
    viewedExecutionState: EXECUTION_STATES.IDLE,
    viewedKind: null,
    hasFile: false,
    hasSteps: false,
    pendingRewind: false,
  });
  const none = INLINE_PROJECTION_UI_TEXT.TEST_RUN_NONE_ACTIVE;
  const continueSlot = continuable
    ? {
        action: rootExecuting
          ? WORKFLOW_EXECUTION_CONTROL_ACTIONS.NONE
          : WORKFLOW_EXECUTION_CONTROL_ACTIONS.CONTINUE,
        label: "Continue",
        icon: "codicon-debug-continue",
        enabled: !rootExecuting,
        title: rootExecuting
          ? executionActiveTitle(INLINE_PROJECTION_UI_TEXT.ROOT_RUN_TARGET)
          : INLINE_PROJECTION_UI_TEXT.CONTINUE_CHILD_RUN_TITLE,
        emphasized: true,
      }
    : null;
  return {
    slot1: testRunSlot(
      disabledReason === null && !fileChildRun,
      disabledReason ?? INLINE_PROJECTION_UI_TEXT.TEST_RUN_TOOLTIP
    ),
    slot1Hidden: fileChildRun,
    slot2: continueSlot ?? { ...idle.slot2, title: none },
    slot3: { ...idle.slot3, title: none },
    isPausing: false,
    onAction,
  };
}
