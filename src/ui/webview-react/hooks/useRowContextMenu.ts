import type React from "react";
import { useCallback, useRef } from "react";
import { useLongPress } from "./useLongPress";

/** A click this soon after a long press is the press's own release. */
const LONG_PRESS_CLICK_WINDOW_MS = 1000;

/**
 * Opens a row's menu on right-click and on a touch long press. Call
 * `consumeLongPressClick` before acting on a click: it returns true, once, for
 * the click that follows a long press.
 */
export function useRowContextMenu(
  onOpen: ((x: number, y: number) => void) | undefined
) {
  const longPressedAtRef = useRef<number | null>(null);
  const longPressHandlers = useLongPress((x, y) => {
    longPressedAtRef.current = Date.now();
    onOpen?.(x, y);
  });
  const consumeLongPressClick = useCallback(() => {
    const longPressedAt = longPressedAtRef.current;
    if (
      longPressedAt === null ||
      Date.now() - longPressedAt >= LONG_PRESS_CLICK_WINDOW_MS
    ) {
      return false;
    }
    longPressedAtRef.current = null;
    return true;
  }, []);
  const handlers = {
    onContextMenu: onOpen
      ? (event: React.MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          onOpen(event.clientX, event.clientY);
        }
      : undefined,
    ...longPressHandlers,
  };
  return { handlers, consumeLongPressClick };
}
