import React from "react";
import { SUB_WORKFLOW_OPEN_SHORTCUT } from "@root/types/DashboardConstants";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { formatAltShortcut } from "@utils/platform";
import {
  describeSubWorkflowOpenTarget,
  openSubWorkflowTarget,
  type SubWorkflowOpenTarget,
} from "@utils/subWorkflowOpenTarget";
import { Icon } from "../shared/Icon";

/**
 * A workflow step's one-click drill-in: the trailing chevron on its row (and
 * on the final-step card), in the column a prompt step gives its context bar.
 * Always visible, so the way in never hides behind hover or a first run.
 */
export const SubWorkflowOpenButton: React.FC<{
  target: SubWorkflowOpenTarget;
}> = ({ target }) => {
  const { label, title } = describeSubWorkflowOpenTarget(target);
  return (
    <button
      type="button"
      className="shrink-0 self-stretch flex w-5 items-center justify-center rounded-sm border-0 bg-transparent text-description-fg hover:bg-toolbar-hover-bg hover:text-foreground"
      title={`${title} (${formatAltShortcut(SUB_WORKFLOW_OPEN_SHORTCUT)})`}
      aria-label={label}
      data-testid="sub-workflow-open-button"
      onClick={(event) => {
        event.stopPropagation();
        openSubWorkflowTarget(getVsCodeApi(), target);
      }}
    >
      <Icon name="chevron-right" />
    </button>
  );
};
