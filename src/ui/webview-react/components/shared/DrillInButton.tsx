import React from "react";
import { Icon } from "./Icon";

export interface DrillInButtonProps {
  /** Accessible name, e.g. "Open child run". */
  label: string;
  title: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Layout classes from the surface it sits on (stretch, width). */
  className?: string;
  "data-testid"?: string;
}

/**
 * The chevron that drills into a workflow step's child run (or its
 * definition). One look wherever a step offers it: the steps panel row, the
 * final-step card and the step's header in the output.
 */
export const DrillInButton: React.FC<DrillInButtonProps> = ({
  label,
  title,
  onClick,
  className,
  "data-testid": testId,
}) => (
  <button
    type="button"
    className={`flex shrink-0 items-center justify-center rounded-sm border-0 bg-transparent text-description-fg hover:bg-toolbar-hover-bg hover:text-foreground ${className ?? ""}`}
    title={title}
    aria-label={label}
    data-testid={testId}
    onClick={onClick}
  >
    <Icon name="chevron-right" />
  </button>
);
