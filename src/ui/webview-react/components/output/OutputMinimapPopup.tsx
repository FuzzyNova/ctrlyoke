import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import React, { useEffect, useRef, useState } from "react";

/** Tail triangle height; offsets keep its tip on the marker's center. */
const POPUP_TAIL_PX = 10;

interface OutputMinimapPopupProps {
  /** Accessible name of the marker and popup together. */
  label: string;
  /** Horizontal position and any dimming of the marker. */
  className: string;
  /** A marker standing for several things lists them all. */
  isGroup: boolean;
  isPinned: boolean;
  onDismissPin: () => void;
  /**
   * Measured rail height. While 0 the marker is always a lone one and is
   * placed by percentage instead of by `topPx`/`bottomPx`.
   */
  railHeightPx: number;
  topPx: number;
  bottomPx: number;
  scrollFraction: number;
  unmeasuredHeightPx: number;
  /**
   * Escape closes the popup even while the pointer or focus is still on it,
   * and moves focus back to the `data-minimap-anchor` button.
   */
  closesOnEscape?: boolean;
  heading?: string;
  rows: React.ReactNode;
  /** The marker itself. */
  children: (isOpen: boolean) => React.ReactNode;
}

/**
 * A rail marker and its speech-bubble popup, which opens while hovered,
 * focused, or pinned.
 *
 * The popup is only mounted while open, so a run with thousands of markers
 * doesn't keep thousands of hidden buttons in the DOM. Popup and marker are
 * siblings inside the one container that owns the hover/focus handlers, so
 * moving the mouse from the marker onto the popup never leaves the container.
 */
export const OutputMinimapPopup: React.FC<OutputMinimapPopupProps> = ({
  label,
  className,
  isGroup,
  isPinned,
  onDismissPin,
  railHeightPx,
  topPx,
  bottomPx,
  scrollFraction,
  unmeasuredHeightPx,
  closesOnEscape = false,
  heading,
  rows,
  children,
}) => {
  const [isHovered, setIsHovered] = useState(false);
  const [hasFocus, setHasFocus] = useState(false);
  // Set by Escape; a pin, or leaving and coming back, opens the popup again.
  const [isDismissed, setIsDismissed] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isOpen = isPinned || (!isDismissed && (isHovered || hasFocus));

  useEffect(() => {
    if (!closesOnEscape || !isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== KEYBOARD_KEYS.ESCAPE) return;
      event.stopPropagation();
      const container = containerRef.current;
      if (container?.contains(document.activeElement)) {
        container
          .querySelector<HTMLElement>("[data-minimap-anchor]")
          ?.focus({ preventScroll: true });
      }
      setIsDismissed(true);
      onDismissPin();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [closesOnEscape, isOpen, onDismissPin]);

  const isMeasured = railHeightPx > 0;
  const heightPx = bottomPx - topPx;
  // A grouped popup can be tall, so it grows away from the nearer rail edge
  // instead of centering on the marker and spilling over the output header.
  const opensUpward =
    isGroup && isMeasured && topPx + heightPx / 2 > railHeightPx / 2;
  const tailOffsetPx = heightPx / 2 - POPUP_TAIL_PX / 2;
  const containerStyle: React.CSSProperties = isMeasured
    ? { top: `${topPx}px`, height: `${heightPx}px` }
    : {
        top: `clamp(3px, ${scrollFraction * 100}%, calc(100% - 3px))`,
        height: `${unmeasuredHeightPx}px`,
        transform: "translateY(-50%)",
      };
  const alignClass = !isGroup
    ? "items-center"
    : opensUpward
      ? "items-end"
      : "items-start";
  const tailStyle: React.CSSProperties = !isGroup
    ? {}
    : opensUpward
      ? { alignSelf: "flex-end", marginBottom: `${tailOffsetPx}px` }
      : { alignSelf: "flex-start", marginTop: `${tailOffsetPx}px` };

  return (
    // The mouse/focus listeners only decide whether the popup is mounted;
    // keyboard users reach the same popup by focusing the marker button, which
    // is a real interactive element.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={containerRef}
      role="group"
      aria-label={label}
      // An open popup sits above every other marker on the rail.
      className={`group absolute flex flex-row ${alignClass} ${isOpen ? "z-overlay" : "z-header"} ${className}`}
      style={containerStyle}
      onMouseEnter={() => {
        setIsDismissed(false);
        setIsHovered(true);
      }}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={(e) => {
        // Not Escape moving focus from the popup back to the marker.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDismissed(false);
        }
        setHasFocus(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDismissed(false);
          setHasFocus(false);
        }
      }}
    >
      {isOpen && (
        <div className="flex items-stretch mr-[3px]">
          {/* Bubble body */}
          <div
            className="flex flex-col justify-center gap-1 px-2 py-1.5 rounded-l rounded-r-none bg-dropdown-bg border border-panel-border shadow-lg"
            style={{ whiteSpace: "nowrap" }}
          >
            {heading && (
              <div className="text-xxs text-description-fg leading-tight">
                {heading}
              </div>
            )}
            <div
              className={
                isGroup
                  ? "flex flex-col gap-1.5 max-h-48 overflow-y-auto pr-1"
                  : "contents"
              }
            >
              {rows}
            </div>
          </div>

          {/* Tail triangle pointing right toward the marker */}
          <div
            className="self-center shrink-0 text-dropdown-bg"
            style={{
              width: 0,
              height: 0,
              borderTop: `${POPUP_TAIL_PX / 2}px solid transparent`,
              borderBottom: `${POPUP_TAIL_PX / 2}px solid transparent`,
              borderLeft: "5px solid currentColor",
              filter:
                "drop-shadow(1px 0 0 var(--vscode-panel-border, rgba(128,128,128,0.35)))",
              ...tailStyle,
            }}
          />
        </div>
      )}

      {children(isOpen)}
    </div>
  );
};
