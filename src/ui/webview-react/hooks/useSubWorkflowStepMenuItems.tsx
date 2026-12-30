import { useCallback, useState } from "react";
import type { InlinePathSegment } from "@root/types/CtrlYokeTypes";
import {
  STEP_LIST_READ_ONLY_LABEL,
  STEP_STATUS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  SUB_WORKFLOW_OPEN_TARGET_KINDS,
  type StepStatus,
} from "@root/types/DashboardConstants";
import type { ChildRunAddress } from "@root/types/SubWorkflowTypes";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import { useIsStepListBlocked } from "@hooks/useIsStepListBlocked";
import type { WorkflowStep } from "@store/workflowStore";
import { requestDeleteChildRun } from "@utils/stepChildRuns";
import {
  describeSubWorkflowOpenTarget,
  openSubWorkflowTarget,
  resolveSubWorkflowOpenTarget,
  subWorkflowRunTargetLabel,
} from "@utils/subWorkflowOpenTarget";
import type { ContextMenuEntry } from "../components/shared/ContextMenu";
import { DeleteChildRunModal } from "../components/steps/DeleteChildRunModal";

const LABELS = SUB_WORKFLOW_DASHBOARD_LABELS;

/**
 * A workflow step's context-menu entries: the row chevron's target (**Open
 * Child Run** or **Open Workflow**) and, for a child run, **Delete Child
 * Run…** with its confirmation. The Runs list is offered only when it holds a
 * choice, so this is where a single attempt is deleted. Shared by the queue
 * rows' menu and the final step's.
 */
export function useSubWorkflowStepMenuItems() {
  const [pendingDelete, setPendingDelete] = useState<{
    address: ChildRunAddress;
    label: string;
  } | null>(null);
  const isStepListBlocked = useIsStepListBlocked();

  const buildSubWorkflowMenuItems = useCallback(
    (
      step: WorkflowStep | null | undefined,
      status: StepStatus | null | undefined,
      segment: InlinePathSegment | undefined
    ): ContextMenuEntry[] => {
      const ui = useUiStore.getState();
      const target = resolveSubWorkflowOpenTarget({
        step,
        status,
        segment,
        viewed: ui.displayedViewAddress,
        frames: ui.inlineFrames,
      });
      if (!target) return [];
      const entries: ContextMenuEntry[] = [
        {
          label: describeSubWorkflowOpenTarget(target).menuLabel,
          icon: "codicon-chevron-right",
          disabled: false,
          onClick: () => openSubWorkflowTarget(getVsCodeApi(), target),
        },
      ];
      if (target.kind === SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN) {
        const active =
          status === STEP_STATUS.RUNNING || status === STEP_STATUS.SENT;
        entries.push({
          label: LABELS.deleteChildRun,
          icon: "codicon-trash",
          disabled: active || isStepListBlocked,
          title: LABELS.runsDeleteTitle,
          disabledTitle: isStepListBlocked
            ? STEP_LIST_READ_ONLY_LABEL
            : LABELS.deleteChildRunActiveTitle,
          onClick: () =>
            setPendingDelete({
              address: target.address,
              label: subWorkflowRunTargetLabel(target),
            }),
        });
      }
      return [...entries, { type: "divider" }];
    },
    [isStepListBlocked]
  );

  const childRunDeleteModal = (
    <DeleteChildRunModal
      subject={pendingDelete?.label ?? null}
      onConfirm={() => {
        if (pendingDelete) requestDeleteChildRun(pendingDelete.address);
        setPendingDelete(null);
      }}
      onCancel={() => setPendingDelete(null)}
    />
  );

  return { buildSubWorkflowMenuItems, childRunDeleteModal };
}
