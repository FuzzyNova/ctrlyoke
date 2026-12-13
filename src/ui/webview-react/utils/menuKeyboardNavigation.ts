import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";

/** The enabled WAI-ARIA menu items inside `menu`, in document order. */
export function enabledMenuItems(menu: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    menu.querySelectorAll<HTMLButtonElement>(
      ':is([role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]):not(:disabled)'
    )
  );
}

/** Index of the item a navigation key moves to, or null for other keys. */
function nextMenuItemIndex(
  key: string,
  current: number,
  count: number
): number | null {
  switch (key) {
    case KEYBOARD_KEYS.ARROW_DOWN:
      return current < 0 ? 0 : (current + 1) % count;
    case KEYBOARD_KEYS.ARROW_UP:
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case KEYBOARD_KEYS.HOME:
      return 0;
    case KEYBOARD_KEYS.END:
      return count - 1;
    default:
      return null;
  }
}

/**
 * Handles a menu's navigation keys: ArrowUp/ArrowDown wrap through the
 * enabled items inside `menu` and Home/End jump to the ends. Returns true
 * (after preventing the default) when the key moved focus.
 */
export function moveMenuFocus(
  event: { key: string; preventDefault(): void },
  menu: HTMLElement
): boolean {
  const items = enabledMenuItems(menu);
  if (items.length === 0) return false;
  const next = nextMenuItemIndex(
    event.key,
    items.indexOf(document.activeElement as HTMLButtonElement),
    items.length
  );
  if (next === null) return false;
  event.preventDefault();
  items[next].focus({ preventScroll: true });
  return true;
}
