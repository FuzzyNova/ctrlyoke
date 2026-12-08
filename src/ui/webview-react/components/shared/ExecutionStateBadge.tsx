import React from "react";
import {
  getExecutionStateBadgeClass,
  getExecutionStateBadgeIcon,
} from "../../utils/status";
import { Icon } from "./Icon";
import { EXECUTION_STATES } from "@root/types/DashboardConstants";

interface ExecutionStateBadgeProps {
  state: string;
  /**
   * Compact layouts render the state's codicon instead of its text. The icon
   * stays inside the coloured badge so the state is still readable at a
   * glance — an unwrapped icon inherits the row's foreground colour and loses
   * the only signal a narrow row has left.
   */
  isNarrow?: boolean;
  /**
   * The run was prepared but has executed nothing. Relabels only the IDLE
   * pill — any other state already says more than "not started" would.
   */
  unstarted?: boolean;
  /** Optional label for a specialized terminal outcome while retaining its state styling. */
  labelOverride?: string;
  /** Optional detail shown to assistive technology and on narrow layouts. */
  titleOverride?: string;
  /** Sized like the step rows' chips (`text-xxs`) rather than as a pill. */
  chipSized?: boolean;
  className?: string;
}

const UNSTARTED_LABEL = "not started";

/**
 * ExecutionStateBadge - the uppercase state pill shared by the workflow
 * dropdown rows, the run panel rows, and the WorkflowSwitcher header.
 *
 * Single source for badge colour, casing, and narrow icon fallback so those
 * surfaces cannot drift apart.
 */
export const ExecutionStateBadge: React.FC<ExecutionStateBadgeProps> = ({
  state,
  isNarrow = false,
  unstarted = false,
  labelOverride,
  titleOverride,
  chipSized = false,
  className = "",
}) => {
  const label =
    labelOverride ??
    (unstarted && state === EXECUTION_STATES.IDLE ? UNSTARTED_LABEL : state);
  return (
    <span
      className={`inline-flex items-center rounded-sm py-px font-semibold uppercase ${chipSized ? "px-1 text-xxs" : "px-1.5 text-xs"} ${getExecutionStateBadgeClass(state)} ${className}`}
      title={titleOverride ?? (isNarrow ? label : undefined)}
      role="status"
    >
      {isNarrow ? <Icon name={getExecutionStateBadgeIcon(state)} /> : label}
    </span>
  );
};
