import React from "react";
import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import { Icon } from "./Icon";

/** Tooltip for the pencil on an Inherit row. */
export const EDIT_WORKFLOW_VALUE_TITLE = "Edit workflow value";
/** Tooltip when the workflow is read-only, so it never promises an edit. */
export const SHOW_WORKFLOW_VALUE_TITLE = "Show workflow value";

interface InheritEditButtonProps {
  onClick: () => void;
  /** Tooltip and accessible name. Defaults to "Edit workflow value". */
  title?: string;
}

/**
 * Pencil on a select's Inherit row that leads to the workflow's own value.
 * Always visible (unlike the hover-only hide button it sits beside) and never
 * selects the row it is on.
 */
export const InheritEditButton: React.FC<InheritEditButtonProps> = ({
  onClick,
  title = EDIT_WORKFLOW_VALUE_TITLE,
}) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    onClick={(e) => {
      e.stopPropagation();
      onClick();
    }}
    onKeyDown={(e) => {
      // The enclosing listbox treats Enter as "commit the highlighted row" and
      // a space as type-ahead (preventing the click), so keep both for us.
      if (e.key === KEYBOARD_KEYS.ENTER || e.key === KEYBOARD_KEYS.SPACE) {
        e.stopPropagation();
      }
    }}
    className="shrink-0 px-1.5 py-1.5 text-description-fg hover:text-foreground focus:outline-hidden border-none bg-transparent"
  >
    <Icon name="edit" className="text-xs" />
  </button>
);
