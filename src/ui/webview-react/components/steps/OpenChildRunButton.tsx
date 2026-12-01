import React from "react";
import {
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunRef, WorkflowKey } from "@root/types/CtrlYokeTypes";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { navigateToWorkflowAddress } from "@utils/runNavigation";

export interface WorkflowRunLink {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  workflowName?: string;
}

/** The "Open run →" link a workflow step's card offers for its child run. */
export const OpenChildRunButton: React.FC<{ run: WorkflowRunLink }> = ({
  run,
}) => (
  <button
    type="button"
    className="mt-1 text-xxs text-link-fg hover:underline"
    onClick={(event) => {
      event.stopPropagation();
      navigateToWorkflowAddress(
        getVsCodeApi(),
        {
          workflowKey: run.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: run.runRef,
        },
        run.workflowName
      );
    }}
  >
    {SUB_WORKFLOW_DASHBOARD_LABELS.openRun}
  </button>
);
