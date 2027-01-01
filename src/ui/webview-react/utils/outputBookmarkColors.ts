/**
 * How each bookmark color looks: its label and theme variable. The menu, the
 * outline, and the minimap flags all read this, so they cannot disagree.
 */
import {
  OUTPUT_BOOKMARK_COLORS,
  type OutputBookmarkColor,
} from "@root/types/DashboardConstants";

export const OUTPUT_BOOKMARK_COLOR_STYLES: Readonly<
  Record<OutputBookmarkColor, { label: string; cssColor: string }>
> = {
  [OUTPUT_BOOKMARK_COLORS.ORANGE]: {
    label: "Orange",
    cssColor: "var(--vscode-charts-orange)",
  },
  [OUTPUT_BOOKMARK_COLORS.PURPLE]: {
    label: "Purple",
    cssColor: "var(--vscode-charts-purple)",
  },
  [OUTPUT_BOOKMARK_COLORS.RED]: {
    label: "Red",
    cssColor: "var(--vscode-charts-red)",
  },
  [OUTPUT_BOOKMARK_COLORS.CYAN]: {
    label: "Cyan",
    cssColor: "var(--vscode-terminal-ansiCyan)",
  },
  [OUTPUT_BOOKMARK_COLORS.MAGENTA]: {
    label: "Magenta",
    cssColor: "var(--vscode-terminal-ansiMagenta)",
  },
};
