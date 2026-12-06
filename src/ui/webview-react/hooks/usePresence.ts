import { useCallback, useEffect, useState } from "react";
import type { AnimationEvent } from "react";

export interface Presence {
  /** Whether the element should be in the DOM: while visible, and while it animates out. */
  rendered: boolean;
  /** True between `visible` turning false and the exit animation finishing. */
  closing: boolean;
  /** Attach to the animated element: unmounts as soon as its own exit animation ends. */
  onAnimationEnd: (event: AnimationEvent<HTMLElement>) => void;
}

/**
 * Keeps an element mounted long enough to play its exit animation.
 *
 * Opening renders immediately. Closing keeps `rendered` true and flags
 * `closing` so the caller can swap in its exit animation class, then drops
 * the element when that animation ends, or after `exitDurationMs` as a safety
 * net (an animation that never runs: reduced motion, a hidden page, jsdom).
 * Reopening mid-exit cancels the exit.
 */
export function usePresence(
  visible: boolean,
  exitDurationMs: number
): Presence {
  const [previousVisible, setPreviousVisible] = useState(visible);
  const [closingState, setClosing] = useState(false);
  // The render that sees `visible` flip already returns the new phase, so a
  // caller deciding on `rendered` in the same pass never sees a stale one.
  let closing = closingState;
  if (visible !== previousVisible) {
    setPreviousVisible(visible);
    setClosing(!visible);
    closing = !visible;
  }

  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), exitDurationMs);
    return () => clearTimeout(timer);
  }, [closing, exitDurationMs]);

  const onAnimationEnd = useCallback(
    (event: AnimationEvent<HTMLElement>) => {
      // A descendant's animation bubbles here too; only our own exit counts.
      if (closing && event.target === event.currentTarget) setClosing(false);
    },
    [closing]
  );

  return { rendered: visible || closing, closing, onAnimationEnd };
}
