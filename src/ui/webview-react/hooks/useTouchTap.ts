import { useCallback, useRef } from "react";
import type React from "react";

/** Pixels a finger may drift and still count as a tap (matches useLongPress). */
const TAP_MOVE_THRESHOLD = 10;

/**
 * Controls that own their own tap. A touch that starts on one of these inside
 * a larger tap target (the Steps header's Add and Close buttons) belongs to
 * that control, not to the row around it.
 */
const NESTED_CONTROL_SELECTOR =
  "button, a[href], input, select, textarea, [role='button'], [role='menuitem']";

/** Handlers to spread onto the button that {@link useTouchTap} activates. */
export interface TouchTapHandlers {
  onClick: (event: React.MouseEvent<HTMLElement>) => void;
  onTouchStart: (event: React.TouchEvent<HTMLElement>) => void;
  onTouchMove: (event: React.TouchEvent<HTMLElement>) => void;
  onTouchEnd: (event: React.TouchEvent<HTMLElement>) => void;
  onTouchCancel: () => void;
}

/**
 * Activates a control on the finger lifting instead of on the synthetic
 * `click` mobile WebKit derives from the touch.
 *
 * iOS Safari sometimes delivers the tap's hover and pressed styling but never
 * the `click` (its content-change observer, or a hit-test that moved under the
 * finger, can drop it), so a panel toggle silently does nothing. This handles
 * the tap at `touchend` and calls `preventDefault()` there, which also stops
 * the browser's own click from following, so the action runs exactly once.
 * A touch that moves past the threshold (a scroll) or ends with other fingers
 * down is left alone, as is a touch that starts on a nested control (see
 * {@link NESTED_CONTROL_SELECTOR}). Mouse and keyboard activation still go
 * through `onClick`. `onActivate` receives the click or touchend event, so a
 * caller can still stop it propagating.
 */
export function useTouchTap(
  onActivate: (event: React.SyntheticEvent<HTMLElement>) => void
): TouchTapHandlers {
  const onActivateRef = useRef(onActivate);
  onActivateRef.current = onActivate;
  const startRef = useRef<{ x: number; y: number } | null>(null);

  const onTouchCancel = useCallback(() => {
    startRef.current = null;
  }, []);

  const onTouchStart = useCallback((event: React.TouchEvent<HTMLElement>) => {
    startRef.current = null;
    if (event.touches.length !== 1) return;
    const nestedControl =
      event.target instanceof Element
        ? event.target.closest(NESTED_CONTROL_SELECTOR)
        : null;
    if (nestedControl && nestedControl !== event.currentTarget) return;
    const touch = event.touches[0];
    startRef.current = { x: touch.clientX, y: touch.clientY };
  }, []);

  const onTouchMove = useCallback((event: React.TouchEvent<HTMLElement>) => {
    const start = startRef.current;
    const touch = event.touches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.hypot(dx, dy) > TAP_MOVE_THRESHOLD) startRef.current = null;
  }, []);

  const onTouchEnd = useCallback((event: React.TouchEvent<HTMLElement>) => {
    const start = startRef.current;
    startRef.current = null;
    // A touchend that can't be cancelled can't stop the browser's own click
    // either; leave that one to onClick rather than activate twice.
    if (!start || event.touches.length > 0 || !event.cancelable) return;
    event.preventDefault();
    onActivateRef.current(event);
  }, []);

  const onClick = useCallback((event: React.MouseEvent<HTMLElement>) => {
    onActivateRef.current(event);
  }, []);

  return { onClick, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel };
}
