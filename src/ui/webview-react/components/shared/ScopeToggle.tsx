import React from "react";
import { Icon } from "./Icon";
import {
  SETTING_SCOPES,
  SETTING_WRITE_SCOPE_LABELS,
} from "@root/types/DashboardConstants";

export interface ScopeToggleOption<T extends string> {
  value: T;
  label: string;
  /** Codicon class, e.g. "codicon-person" */
  icon: string;
  title?: string;
  disabled?: boolean;
}

export const SETTING_SCOPE_OPTIONS = [
  {
    value: SETTING_SCOPES.USER,
    label: SETTING_WRITE_SCOPE_LABELS[SETTING_SCOPES.USER],
    icon: "codicon-person",
    title: "Show and edit User values; new items go to User",
  },
  {
    value: SETTING_SCOPES.WORKSPACE,
    label: SETTING_WRITE_SCOPE_LABELS[SETTING_SCOPES.WORKSPACE],
    icon: "codicon-project",
    title: "Show and edit Workspace values; new items go to Workspace",
  },
] as const;

interface ScopeToggleProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly [ScopeToggleOption<T>, ScopeToggleOption<T>];
  ariaLabel: string;
  ariaDescription?: string;
  className?: string;
  /** Render icons only, dropping the visible label text (still exposed via title/aria-label). */
  iconOnly?: boolean;
}

/**
 * Two-option segmented control (e.g. User/Workspace) built on the shared
 * `cy-mode-switch` CSS classes (globals.css) — single-sourced so every scope
 * picker in the app looks and behaves identically.
 */
export function ScopeToggle<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  ariaDescription,
  className,
  iconOnly = false,
}: ScopeToggleProps<T>): React.ReactElement {
  const [first, second] = options;

  return (
    <div
      className={`cy-mode-switch${className ? ` ${className}` : ""}`}
      role="group"
      aria-label={ariaLabel}
      title={ariaDescription}
    >
      <button
        type="button"
        onClick={() => onChange(first.value)}
        className={`cy-mode-switch-btn ${value === first.value ? "cy-mode-switch-btn-active" : "cy-mode-switch-btn-inactive"}`}
        title={first.title ?? first.label}
        aria-label={first.label}
        aria-pressed={value === first.value}
        disabled={first.disabled}
      >
        <Icon name={first.icon} />
        {!iconOnly && first.label}
      </button>
      <div className="cy-mode-switch-divider">
        <div className="w-px h-full bg-current opacity-40" />
      </div>
      <button
        type="button"
        onClick={() => onChange(second.value)}
        className={`cy-mode-switch-btn ${value === second.value ? "cy-mode-switch-btn-active" : "cy-mode-switch-btn-inactive"}`}
        title={second.title ?? second.label}
        aria-label={second.label}
        aria-pressed={value === second.value}
        disabled={second.disabled}
      >
        <Icon name={second.icon} />
        {!iconOnly && second.label}
      </button>
    </div>
  );
}
