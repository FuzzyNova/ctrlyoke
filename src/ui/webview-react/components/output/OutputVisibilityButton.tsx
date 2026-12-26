import React from "react";

export interface OutputVisibilityButtonProps {
  /** Visible label: "Hide", "Show", "Show subagent". */
  children: React.ReactNode;
  onClick: () => void;
  "aria-label"?: string;
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
  /** Layout classes from the row it sits in (margins). */
  className?: string;
}

/**
 * The bordered Hide/Show button of the output stream: hidden steps, filtered
 * runs, subagents and a child run's latest output. Its height is one
 * `outputChromeLineHeight` plus the border (`outputVisibilityButtonHeight`),
 * which the row estimates rely on.
 */
export const OutputVisibilityButton: React.FC<OutputVisibilityButtonProps> = ({
  children,
  onClick,
  className,
  ...ariaProps
}) => (
  <button
    type="button"
    className={`shrink-0 whitespace-nowrap rounded-sm border border-btn-border px-2 text-xs normal-case tracking-normal text-link-fg hover:bg-toolbar-hover-bg hover:text-link-active-fg${className ? ` ${className}` : ""}`}
    onClick={onClick}
    {...ariaProps}
  >
    {children}
  </button>
);
