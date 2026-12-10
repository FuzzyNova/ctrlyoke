import type React from "react";

/** The CSS property a sliding drawer animates. */
const DRAWER_SLIDE_PROPERTY = "transform";

/**
 * Whether a `transitionend` is the drawer's own slide finishing, not a
 * transition bubbling up from something inside it.
 */
export function isDrawerSlideTransitionEnd(
  event: React.TransitionEvent<HTMLElement>
): boolean {
  return (
    event.target === event.currentTarget &&
    event.propertyName === DRAWER_SLIDE_PROPERTY
  );
}
