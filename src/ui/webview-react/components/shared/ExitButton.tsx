import React from "react";
import { Icon } from "./Icon";
import { useTouchTap } from "@hooks/useTouchTap";

interface ExitButtonProps extends Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label" | "onClick"
> {
  "aria-label": string;
  /**
   * Runs on a click, or on a touch tap as the finger lifts (see useTouchTap):
   * the event is the click or the touchend.
   */
  onClick?: (event: React.SyntheticEvent<HTMLElement>) => void;
}

/**
 * Classes of the exit button, and of its codicon, for DOM built outside React
 * (CodeMirror's search panel) that must match it.
 */
export const EXIT_BUTTON_CLASS =
  "cy-exit-button control-button flex h-(--cy-exit-button-size) w-(--cy-exit-button-size) appearance-none items-center justify-center rounded-sm border border-btn-border bg-btn-secondary-bg p-0 leading-none text-btn-secondary-fg transition-colors hover:bg-btn-secondary-hover";
export const EXIT_BUTTON_ICON_CLASS = "block leading-none";

/**
 * Standard icon-only control for dismissing a panel, drawer, or popup. Sized
 * by --cy-exit-button-size, so it grows on a touchscreen with the section
 * header buttons it sits beside.
 */
export const ExitButton: React.FC<ExitButtonProps> = ({
  className = "",
  type = "button",
  "aria-label": ariaLabel,
  onClick,
  ...props
}) => {
  const tap = useTouchTap((event) => onClick?.(event));
  return (
    <button
      type={type}
      className={`${EXIT_BUTTON_CLASS} ${className}`}
      aria-label={ariaLabel}
      {...props}
      {...tap}
    >
      <Icon name="close" className={EXIT_BUTTON_ICON_CLASS} />
    </button>
  );
};
