import React from "react";
import { Icon } from "./Icon";

interface ExpandCollapseAllDiffsButtonProps {
  anyDiffCollapsed: boolean;
  onExpand: () => void;
  onCollapse: () => void;
  disabled?: boolean;
  /** Button classes; defaults to a padded `.icon-btn`. */
  className?: string;
}

export const ExpandCollapseAllDiffsButton: React.FC<
  ExpandCollapseAllDiffsButtonProps
> = ({
  anyDiffCollapsed,
  onExpand,
  onCollapse,
  disabled,
  className = "icon-btn py-1 px-1",
}) => (
  <button
    className={className}
    title={anyDiffCollapsed ? "Expand all diffs" : "Collapse all diffs"}
    aria-label={anyDiffCollapsed ? "Expand all diffs" : "Collapse all diffs"}
    disabled={disabled}
    onClick={() => (anyDiffCollapsed ? onExpand() : onCollapse())}
  >
    <Icon
      name={anyDiffCollapsed ? "codicon-expand-all" : "codicon-collapse-all"}
      className="codicon-lg"
    />
  </button>
);
