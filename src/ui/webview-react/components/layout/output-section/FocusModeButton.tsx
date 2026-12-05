import React from "react";
import { FOCUS_MODE_LABELS } from "@utils/focusMode";
import { Icon } from "../../shared/Icon";

interface FocusModeButtonProps {
  isFocusMode: boolean;
  onToggle: () => void;
  className?: string;
}

/**
 * Toggles focus mode, where the output and step editor fill the window. Shown
 * in the output header, and on the collapsed output bar while focus mode is on
 * so there is always a way out besides Escape.
 */
export const FocusModeButton: React.FC<FocusModeButtonProps> = ({
  isFocusMode,
  onToggle,
  className = "",
}) => {
  const label = isFocusMode ? FOCUS_MODE_LABELS.exit : FOCUS_MODE_LABELS.enter;
  return (
    <button
      type="button"
      className={`icon-btn cy-section-header-btn ${
        isFocusMode
          ? "text-widget-highlight-fg hover:text-widget-highlight-fg-hover"
          : ""
      } ${className}`}
      title={label}
      aria-label={isFocusMode ? FOCUS_MODE_LABELS.exit : "Focus mode"}
      aria-pressed={isFocusMode}
      onClick={onToggle}
    >
      <Icon
        name={isFocusMode ? "codicon-screen-normal" : "codicon-screen-full"}
        className="codicon-lg"
      />
    </button>
  );
};
