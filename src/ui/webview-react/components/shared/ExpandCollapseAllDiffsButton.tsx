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

/**
 * The label and icon of the expand/collapse-all control, shared by the button
 * and by an overflow menu row standing in for it.
 */
export function expandCollapseAllDiffsAction(anyDiffCollapsed: boolean): {
  label: string;
  icon: string;
} {
  return anyDiffCollapsed
    ? { label: "Expand all diffs", icon: "codicon-expand-all" }
    : { label: "Collapse all diffs", icon: "codicon-collapse-all" };
}

export const ExpandCollapseAllDiffsButton: React.FC<
  ExpandCollapseAllDiffsButtonProps
> = ({
  anyDiffCollapsed,
  onExpand,
  onCollapse,
  disabled,
  className = "icon-btn py-1 px-1",
}) => {
  const { label, icon } = expandCollapseAllDiffsAction(anyDiffCollapsed);
  return (
    <button
      className={className}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={() => (anyDiffCollapsed ? onExpand() : onCollapse())}
    >
      <Icon name={icon} className="codicon-lg" />
    </button>
  );
};
