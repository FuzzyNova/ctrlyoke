import React from "react";
import { Icon } from "./Icon";

interface HeaderResetAllButtonProps {
  /** Tooltip and accessible name, e.g. "Reset all to defaults". */
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

/**
 * The "reset every property" button in a properties panel's title bar
 * (Workflow Properties, Prompt Properties). Sized like a section header
 * button, so it grows on a touchscreen with the header around it.
 */
export const HeaderResetAllButton: React.FC<HeaderResetAllButtonProps> = ({
  label,
  onClick,
}) => (
  <button
    type="button"
    className="cy-section-header-btn ml-1 flex items-center justify-center rounded-sm opacity-60 transition-all hover:bg-toolbar-hover-bg hover:opacity-100"
    onClick={onClick}
    title={label}
    aria-label={label}
  >
    <Icon name="debug-restart" className="text-xs" />
  </button>
);
