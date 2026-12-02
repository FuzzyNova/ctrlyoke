import React from "react";
import {
  RUN_UNAVAILABLE_NOTICES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import { navigateToWorkflowAddress } from "@utils/runNavigation";
import { workflowViewAddressKey } from "@utils/viewAddress";

export interface WorkflowRunLink {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  workflowName?: string;
}

/**
 * The "Open run →" link a workflow step's card offers for its child run.
 * Once the host has reported that run deleted (a navigation answered with
 * `RUN_UNAVAILABLE`), it reads "Run deleted" instead of offering a dead link.
 */
export const OpenChildRunButton: React.FC<{ run: WorkflowRunLink }> = ({
  run,
}) => {
  const address: WorkflowViewAddress = {
    workflowKey: run.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: run.runRef,
  };
  const isUnavailable = useUiStore(
    (state) =>
      state.unavailableRunKeys[workflowViewAddressKey(address)] === true
  );
  if (isUnavailable) {
    return (
      <span
        className="mt-1 text-xxs text-description-fg"
        title={RUN_UNAVAILABLE_NOTICES.SUB_WORKFLOW_RUN}
      >
        {SUB_WORKFLOW_DASHBOARD_LABELS.runDeleted}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="mt-1 text-xxs text-link-fg hover:underline"
      onClick={(event) => {
        event.stopPropagation();
        navigateToWorkflowAddress(getVsCodeApi(), address, run.workflowName);
      }}
    >
      {SUB_WORKFLOW_DASHBOARD_LABELS.openRun}
    </button>
  );
};
