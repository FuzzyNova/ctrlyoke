import { STATUS_BAR_OVERLAP_CSS_VAR } from "@utils/statusBarOverlap";

export interface ViewportBounds {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

function rootLengthPx(property: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(
    property
  );
  return parseFloat(value) || 0;
}

/**
 * Bounds of the area the user can actually see and tap, in layout-viewport
 * coordinates (what `position: fixed` and client rects use): the visual
 * viewport when available (it excludes the iOS on-screen keyboard), else the
 * whole window, minus the notch and home-indicator safe areas.
 *
 * Size fixed popups from this, never from `100vh`: on iOS that is the largest
 * the viewport can get, which is taller than what is on screen.
 */
export function visibleViewportBounds(): ViewportBounds {
  const vv = window.visualViewport;
  const top = vv?.offsetTop ?? 0;
  const left = vv?.offsetLeft ?? 0;
  const bottom = vv ? top + vv.height : window.innerHeight;
  const right = vv ? left + vv.width : window.innerWidth;
  return {
    top: Math.max(
      rootLengthPx("--safe-area-top"),
      rootLengthPx(STATUS_BAR_OVERLAP_CSS_VAR),
      top
    ),
    left: Math.max(0, left),
    bottom: Math.min(
      window.innerHeight - rootLengthPx("--safe-area-bottom"),
      bottom
    ),
    right: Math.min(window.innerWidth, right),
  };
}
