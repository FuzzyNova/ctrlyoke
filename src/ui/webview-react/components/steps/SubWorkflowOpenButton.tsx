import React from "react";
import { SUB_WORKFLOW_OPEN_SHORTCUT } from "@root/types/DashboardConstants";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { formatAltShortcut } from "@utils/platform";
import {
  describeSubWorkflowOpenTarget,
  openSubWorkflowTarget,
  type SubWorkflowOpenTarget,
} from "@utils/subWorkflowOpenTarget";
import { DrillInButton } from "../shared/DrillInButton";

/**
 * A workflow step's one-click drill-in: the trailing chevron on its row (and
 * on the final-step card), in the column a prompt step gives its context bar.
 * Always visible, so the way in never hides behind hover or a first run. The
 * output's workflow step header offers the same chevron (`DrillInButton`).
 */
export const SubWorkflowOpenButton: React.FC<{
  target: SubWorkflowOpenTarget;
}> = ({ target }) => {
  const { label, title } = describeSubWorkflowOpenTarget(target);
  return (
    <DrillInButton
      className="self-stretch w-5"
      title={`${title} (${formatAltShortcut(SUB_WORKFLOW_OPEN_SHORTCUT)})`}
      label={label}
      data-testid="sub-workflow-open-button"
      onClick={(event) => {
        event.stopPropagation();
        openSubWorkflowTarget(getVsCodeApi(), target);
      }}
    />
  );
};
