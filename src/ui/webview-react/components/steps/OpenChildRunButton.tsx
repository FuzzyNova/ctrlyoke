import React from "react";
import { SUB_WORKFLOW_DASHBOARD_LABELS } from "@root/types/DashboardConstants";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  openChildRunAddress,
  type StepChildRun,
} from "@utils/inlineAddressNavigation";

export type { StepChildRun };

/**
 * The "Open run →" link a workflow step's card offers for its child run. It
 * opens the child through `OPEN_INLINE_ADDRESS`; the host answers a deleted
 * run with a notice. Round 9's "Runs of this step" menu replaces it.
 */
export const OpenChildRunButton: React.FC<{ run: StepChildRun }> = ({
  run,
}) => (
  <button
    type="button"
    className="mt-1 text-xxs text-link-fg hover:underline"
    onClick={(event) => {
      event.stopPropagation();
      openChildRunAddress(getVsCodeApi(), run);
    }}
  >
    {SUB_WORKFLOW_DASHBOARD_LABELS.openRun}
  </button>
);
