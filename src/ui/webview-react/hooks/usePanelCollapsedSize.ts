import { useMemo } from "react";
import { PANEL_COLLAPSED_SIZE_DEFAULT_PX } from "@/constants";
import { useMediaQuery } from "@hooks/useMediaQuery";

/**
 * The CSS custom property holding the Output and Editor section header height
 * (`.cy-section-header`). It is taller on touchscreens (`pointer: coarse`).
 */
const SECTION_HEADER_HEIGHT_VAR = "--cy-section-header-height";

/**
 * Pixel height of a collapsed Output or Editor panel: exactly its header row,
 * read from `--cy-section-header-height` so `styles/globals.css` stays the one
 * place the height is set. Falls back to {@link PANEL_COLLAPSED_SIZE_DEFAULT_PX}
 * when the stylesheet isn't loaded (unit tests).
 */
export function readPanelCollapsedSizePx(): number {
  const value = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue(
      SECTION_HEADER_HEIGHT_VAR
    )
  );
  return Number.isFinite(value) && value > 0
    ? value
    : PANEL_COLLAPSED_SIZE_DEFAULT_PX;
}

/**
 * {@link readPanelCollapsedSizePx}, re-read only when the pointer type changes
 * (the only thing that changes the header height).
 */
export function usePanelCollapsedSizePx(): number {
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  // The media query is what changes the CSS value, so it is the dependency.
  return useMemo(() => readPanelCollapsedSizePx(), [isCoarsePointer]);
}
