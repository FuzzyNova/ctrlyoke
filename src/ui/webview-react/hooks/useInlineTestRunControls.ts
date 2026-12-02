import { useCallback, useEffect } from "react";
import {
  CHILD_RUN_TEST_TARGET_KINDS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  EXECUTION_STATES,
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  MESSAGE_TYPES,
  WORKFLOW_EXECUTION_CONTROL_ACTIONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type WorkflowExecutionControlAction,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useDisplayedChildRun } from "@hooks/useDisplayedChildRun";
import { useIsViewingDeletedWorkflow } from "@hooks/useIsViewingDeletedWorkflow";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  childRunTargetKey,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import {
  useIsPauseRequested,
  usePauseRequestStore,
} from "@store/pauseRequestStore";
import { sendMessage } from "@messaging/sendMessage";
import {
  getWorkflowExecutionControls,
  isWorkflowActive,
  type WorkflowExecutionControlsState,
} from "@utils/status";
import { workflowRunAddress, workflowViewAddressKey } from "@utils/viewAddress";

/**
 * Why Test run cannot start now, or null when it can. The host re-checks every
 * one of these (it tests only what the parent has committed, at the revision
 * sent), so this only keeps the dashboard from offering what would be refused.
 */
export function useTestRunDisabledReason(): string | null {
  const top = useUiStore((s) => s.inlineFrames[s.inlineFrames.length - 1]);
  const readOnly = useUiStore((s) => s.inlineProjectionReadOnly);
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
  if (readOnly) return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_READ_ONLY;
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
  const top = ui.inlineFrames[ui.inlineFrames.length - 1];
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

  const onAction = useCallback(
    (action: WorkflowExecutionControlAction) => {
      if (action === WORKFLOW_EXECUTION_CONTROL_ACTIONS.TEST_RUN) {
        launchTestRun();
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
    [activeAddress]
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
  return {
    slot1: testRunSlot(
      disabledReason === null,
      disabledReason ?? INLINE_PROJECTION_UI_TEXT.TEST_RUN_TOOLTIP
    ),
    slot2: { ...idle.slot2, title: none },
    slot3: { ...idle.slot3, title: none },
    isPausing: false,
    onAction,
  };
}

/**
 * The header's Run slot on a sub-workflow child run, or null on any other
 * view. A child lineage only runs as a step of its parent, so its Run slot
 * never re-runs it: it starts a Test run of the inline workflow it ran (the
 * definition its top-level run holds), disabled with the reason when the
 * child comes from a workflow file or a run above it is gone. Pause, Resume
 * and Stop keep acting on the run on screen.
 */
export interface ChildRunTestSlot {
  slot: InlineTestRunControls["slot1"];
  /** Starts the Test run; a no-op while the slot is disabled. */
  launch: () => void;
}

export function useChildRunTestSlot(): ChildRunTestSlot | null {
  const childRun = useDisplayedChildRun();
  const workflowName = useWorkflowStore((s) => s.workflowName);
  const run = childRun
    ? { workflowKey: childRun.workflowKey, runRef: childRun.runRef }
    : null;
  const key = run ? childRunTargetKey(run) : null;
  const entry = useInlineTestRunStore((s) =>
    key ? s.childRunTargets[key] : undefined
  );
  const launching = useInlineTestRunStore((s) => s.launching);
  const hasEntry = entry !== undefined;

  useEffect(() => {
    if (run && !hasEntry) {
      useInlineTestRunStore.getState().requestChildRunTarget(run);
    }
    // `run` is rebuilt per render; its key is its identity.
  }, [key, hasEntry]);

  if (!childRun || !run) return null;
  const target =
    entry?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED
      ? entry.target
      : undefined;
  const slot = (
    enabled: boolean,
    title: string,
    launch: () => void = () => undefined
  ): ChildRunTestSlot => ({
    slot: {
      action: enabled
        ? WORKFLOW_EXECUTION_CONTROL_ACTIONS.TEST_RUN
        : WORKFLOW_EXECUTION_CONTROL_ACTIONS.NONE,
      label: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
      icon: `codicon-${INLINE_TEST_RUN_ICON}`,
      enabled,
      title,
    },
    launch,
  });
  if (!target) {
    return slot(false, INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_STARTING);
  }
  if (target.kind === CHILD_RUN_TEST_TARGET_KINDS.FILE) {
    return slot(false, SUB_WORKFLOW_DASHBOARD_LABELS.testRunFileChild);
  }
  if (target.kind !== CHILD_RUN_TEST_TARGET_KINDS.INLINE) {
    return slot(false, SUB_WORKFLOW_DASHBOARD_LABELS.testRunChildUnavailable);
  }
  if (launching) {
    return slot(false, INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_STARTING);
  }
  // Breadcrumb labels for the levels below the top-level run: each ancestor
  // under the root, then this run's own workflow.
  const frameLabels = [
    ...(childRun.ancestorRuns ?? []).slice(1).map((a) => a.workflowName),
    workflowName ?? childRun.workflowKey,
  ];
  return slot(true, SUB_WORKFLOW_DASHBOARD_LABELS.testRunChildTooltip, () =>
    useInlineTestRunStore.getState().launch(
      {
        address: target.address,
        expectedDefinitionRevision: target.definitionRevision,
        fromChildRun: run,
      },
      frameLabels
    )
  );
}
