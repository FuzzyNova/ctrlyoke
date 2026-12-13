import { forwardRef, useState } from "react";
import type {
  AriaRole,
  CSSProperties,
  KeyboardEventHandler,
  ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { usePresence } from "@hooks/usePresence";
import type { PopupPosition } from "@utils/dropdownUtils";
import { DROPDOWN_ANIMATION_DURATION_MS } from "@utils/panelAnimation";

interface DropdownPortalProps {
  isOpen: boolean;
  popupPos: PopupPosition | null;
  children: ReactNode;
  id?: string;
  role?: AriaRole;
  /** Accessible name, for popups whose role needs one (e.g. `dialog`). */
  ariaLabel?: string;
  /** Additional classes appended to the portal container. */
  className?: string;
  /** Extra inline styles, merged after the computed position. */
  style?: CSSProperties;
  /** Key handler for a popup that manages focus inside itself (a menu). */
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
}

/** What the popup last showed while open, replayed while it animates closed. */
interface OpenSnapshot {
  popupPos: PopupPosition | null;
  children: ReactNode;
}

/**
 * Portaled dropdown container that renders into document.body with position:fixed.
 *
 * Applies the shared `cy-dropdown-popup` class (rounded corners + themed shadow)
 * plus standard background, border, and z-index, and `cy-no-select`: a portal
 * escapes the non-selectable chrome that opened it, so the popup must carry
 * the class itself or iOS selects its option labels on a long press (search
 * inputs inside stay selectable). Returns null when closed or
 * when the position has not yet been computed.
 *
 * Every popup unrolls away from its trigger when it opens and rolls back when
 * it closes. To close, the popup stays mounted for the exit animation, showing
 * the position and content it had while open: callers typically reset both
 * the moment they close (`useDropdownPortalPosition` returns null, a list
 * clears). It is inert and hidden from assistive technology meanwhile. Keep
 * the portal mounted and drive it with `isOpen`; a caller that unmounts it
 * (`{isOpen && <DropdownPortal …>}`) skips the exit animation.
 *
 * Forward-ref so callers can attach a popupRef for outside-click detection.
 */
export const DropdownPortal = forwardRef<HTMLDivElement, DropdownPortalProps>(
  (
    {
      isOpen,
      popupPos,
      children,
      id,
      role,
      ariaLabel,
      className,
      style,
      onKeyDown,
    },
    ref
  ) => {
    const { rendered, closing, onAnimationEnd } = usePresence(
      isOpen,
      DROPDOWN_ANIMATION_DURATION_MS
    );
    const [snapshot, setSnapshot] = useState<OpenSnapshot | null>(null);
    if (
      isOpen &&
      (snapshot?.popupPos !== popupPos || snapshot?.children !== children)
    ) {
      setSnapshot({ popupPos, children });
    } else if (!rendered && snapshot) {
      // Closed for good: don't pin the last content's closures.
      setSnapshot(null);
    }

    const shown = isOpen ? { popupPos, children } : snapshot;
    if (!rendered || !shown?.popupPos) return null;
    const position = shown.popupPos;
    // Flipped above its trigger: unroll upward instead.
    const opensUpward = position.bottom !== undefined;

    return createPortal(
      // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- onKeyDown is only passed with an interactive role (menu, listbox)
      <div
        ref={ref}
        id={id}
        role={role}
        aria-label={ariaLabel}
        aria-hidden={closing || undefined}
        inert={closing}
        onAnimationEnd={onAnimationEnd}
        onKeyDown={onKeyDown}
        className={[
          "cy-dropdown-popup cy-no-select fixed bg-dropdown-bg border border-dropdown-border z-popover flex flex-col",
          closing ? "cy-dropdown-exit" : "cy-dropdown-enter",
          opensUpward && "cy-dropdown-up",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        style={{
          top: position.top,
          bottom: position.bottom,
          left: position.left,
          width: position.width,
          minWidth: position.minWidth,
          maxWidth: position.maxWidth,
          maxHeight: position.maxHeight,
          ...style,
        }}
      >
        {shown.children}
      </div>,
      document.body
    );
  }
);
DropdownPortal.displayName = "DropdownPortal";
