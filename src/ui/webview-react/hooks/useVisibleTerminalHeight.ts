import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * How long to keep re-measuring, every frame, after the last trigger. It has
 * to outlast the mobile keyboard's show/hide animation (~250-350ms on iOS)
 * with margin, because the events that start a measurement do not mark the
 * moment the viewport settles: `focusout` fires before the keyboard starts to
 * close, iOS can deliver `visualViewport` `resize` while the keyboard is still
 * animating, and a pinned root (`useIosVisualViewportRootStyle`) releases a
 * frame or more after that. A single measurement taken in that window used to
 * become the final answer whenever no later event arrived, leaving the
 * terminal clamped short with a blank band above the step editor after the
 * keyboard had closed.
 */
const SETTLE_WINDOW_MS = 750;

/**
 * Clamps the terminal to the visible viewport while a mobile keyboard overlaps
 * the layout viewport, so the control bar stays the terminal's footer instead
 * of sliding under the keyboard. Returns the clamped height in px, or `null`
 * when the terminal's natural height already fits.
 *
 * Phones usually never need it: `interactive-widget=resizes-content` (Chrome)
 * and the iOS root pin both shrink the layout itself. It still matters where
 * neither applies, such as an iPad above the mobile breakpoint.
 */
export function useVisibleTerminalHeight(
  containerRef: RefObject<HTMLDivElement | null>,
  enabled: boolean
): number | null {
  const [visibleHeight, setVisibleHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const visualViewport = window.visualViewport;
    if (!enabled || !visualViewport) {
      setVisibleHeight(null);
      return;
    }

    let animationFrame = 0;
    let settleUntil = 0;

    const measure = () => {
      const parent = containerRef.current?.parentElement;
      if (!parent) {
        setVisibleHeight(null);
        return;
      }

      const parentRect = parent.getBoundingClientRect();
      const viewportBottom = visualViewport.offsetTop + visualViewport.height;
      const availableHeight = Math.floor(
        Math.max(0, viewportBottom - parentRect.top)
      );
      const naturalHeight = Math.round(parentRect.height);

      setVisibleHeight(
        availableHeight > 0 && availableHeight < naturalHeight - 1
          ? availableHeight
          : null
      );
    };

    const tick = (frameTime: number) => {
      animationFrame = 0;
      measure();
      if (frameTime < settleUntil) {
        animationFrame = requestAnimationFrame(tick);
      }
    };

    // Every trigger re-opens the settle window; the frame loop already running
    // (if any) simply keeps going until the window closes.
    const scheduleMeasure = () => {
      settleUntil = performance.now() + SETTLE_WINDOW_MS;
      if (animationFrame === 0) {
        animationFrame = requestAnimationFrame(tick);
      }
    };

    scheduleMeasure();
    visualViewport.addEventListener("resize", scheduleMeasure);
    visualViewport.addEventListener("scroll", scheduleMeasure);
    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("focusin", scheduleMeasure);
    window.addEventListener("focusout", scheduleMeasure);

    // The available terminal region also changes without any viewport/window
    // event: the editor panel auto-expanding when its keyboard opens, a
    // separator drag, the session rail collapsing, or the iOS root pin being
    // released. Those resize the parent via layout alone. Observe the parent
    // only (not the container): our own height write never changes the
    // parent, so there is no feedback loop.
    const observedParent = containerRef.current?.parentElement ?? null;
    const resizeObserver =
      observedParent && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleMeasure)
        : null;
    if (observedParent) {
      resizeObserver?.observe(observedParent);
    }

    return () => {
      cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      visualViewport.removeEventListener("resize", scheduleMeasure);
      visualViewport.removeEventListener("scroll", scheduleMeasure);
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("focusin", scheduleMeasure);
      window.removeEventListener("focusout", scheduleMeasure);
    };
  }, [containerRef, enabled]);

  return visibleHeight;
}
