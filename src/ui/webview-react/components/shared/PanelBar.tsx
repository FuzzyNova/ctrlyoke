import React from "react";
import { Icon } from "./Icon";
import type { PanelShortcutTarget } from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";
import { useTouchTap } from "@hooks/useTouchTap";

interface PanelBarProps {
  /** Section title (shown in horizontal bars, hidden in vertical bars) */
  title: string;
  /** Codicon name without the "codicon-" prefix */
  icon: string;
  /** horizontal = thin strip (vertically-stacked panels like Output/Editor/Settings)
   *  vertical = thin column (side-by-side panels like Prompts) */
  orientation: "horizontal" | "vertical";
  /** Called when the bar is clicked to expand the panel */
  onClick: () => void;
  /** The shortcut that also expands the panel, shown in the tooltip. */
  shortcutTarget?: PanelShortcutTarget;
  /** Optional value icon shown below the primary icon in vertical bars. */
  extraIcon?: React.ReactNode;
  /** Accessible value description for an optional extra icon. */
  extraIconLabel?: string;
}

/**
 * Thin bar rendered when a panel is collapsed — matches VS Code's
 * collapsed-section style (chevron + icon + optional title).
 */
export const PanelBar: React.FC<PanelBarProps> = ({
  title,
  icon,
  orientation,
  onClick,
  shortcutTarget,
  extraIcon,
  extraIconLabel,
}) => {
  const tap = useTouchTap(onClick);
  const tooltipLabel = extraIconLabel ?? `Expand ${title}`;
  const tooltip = shortcutTarget
    ? withPanelShortcutHint(tooltipLabel, shortcutTarget)
    : extraIconLabel;
  if (orientation === "vertical") {
    // Thin vertical column: just chevron + icon, no title text
    return (
      <button
        type="button"
        className="flex h-full w-full appearance-none flex-col items-center justify-start gap-1 border-0 bg-transparent p-0 pt-1.5 text-description-fg transition-colors hover:text-foreground"
        {...tap}
        aria-label={extraIconLabel ?? `Expand ${title}`}
        title={tooltip}
      >
        <Icon name="chevron-right" className="text-xs" />
        <Icon name={icon} className="text-sm" />
        {extraIcon}
      </button>
    );
  }

  // Thin horizontal strip: chevron + icon + title
  return (
    <button
      type="button"
      className="cy-panel-bar"
      {...tap}
      aria-label={`Expand ${title}`}
      title={tooltip}
    >
      <Icon name="chevron-right" className="text-xs" />
      <Icon name={icon} className="text-sm" />
      <span className="text-xs font-semibold uppercase tracking-wide">
        {title}
      </span>
    </button>
  );
};
