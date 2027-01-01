import React from "react";
import { HEADER_BUTTON_SIZES } from "../../constants";
import { Icon } from "./Icon";

type ButtonSizes =
  (typeof HEADER_BUTTON_SIZES)[keyof typeof HEADER_BUTTON_SIZES];

interface ButtonGroupButtonProps {
  icon: string;
  /** Accessible name; also the tooltip unless `title` is given. */
  label: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  /** Drawn as the primary button: a pressed toggle or a pending action. */
  active?: boolean;
  /** Sets `aria-pressed`, for a toggle. */
  pressed?: boolean;
  spin?: boolean;
  /** Extra classes for the icon, such as a status color. */
  iconClassName?: string;
  btnSize: ButtonSizes;
}

/**
 * An icon-only segment of a `.cy-button-group`, as in the dashboard header.
 * Place a `.cy-button-group-divider` between segments.
 */
export const ButtonGroupButton: React.FC<ButtonGroupButtonProps> = ({
  icon,
  label,
  title,
  onClick,
  disabled = false,
  active = false,
  pressed,
  spin = false,
  iconClassName,
  btnSize,
}) => (
  <button
    type="button"
    className={`control-button flex h-full self-stretch items-center justify-center ${btnSize.iconButton} rounded-none border-0 transition-colors ${
      active && !disabled
        ? "cy-contrast-active bg-btn-bg text-btn-fg hover:bg-btn-hover"
        : disabled
          ? "bg-btn-secondary-bg text-btn-secondary-fg opacity-50 cursor-not-allowed"
          : "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
    }`}
    onClick={onClick}
    disabled={disabled}
    title={title ?? label}
    aria-label={label}
    aria-pressed={pressed}
  >
    <Icon
      name={icon}
      className={`${btnSize.icon} ${spin ? "animate-spin" : ""} ${iconClassName ?? ""}`}
    />
  </button>
);
