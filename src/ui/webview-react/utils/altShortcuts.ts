import type { AltShortcutBinding } from "@root/types/DashboardConstants";

export type AltShortcutKeyEvent = Pick<
  KeyboardEvent,
  "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "code"
>;

/** True when `event` is exactly `binding`: Alt, Shift as bound, no Ctrl/Cmd. */
export function matchesAltShortcut(
  event: AltShortcutKeyEvent,
  binding: AltShortcutBinding
): boolean {
  return (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    event.shiftKey === binding.shift &&
    event.code === binding.code
  );
}

/**
 * The dashboard's Alt shortcuts leave the key alone while a modal is open,
 * and while a terminal has focus, where Alt+letter is a readline/meta binding
 * the shell expects to receive.
 */
export function isAltShortcutLeftToFocus(event: KeyboardEvent): boolean {
  const focused = event.target instanceof Element ? event.target : null;
  return Boolean(
    focused?.closest(".xterm") || document.querySelector('[aria-modal="true"]')
  );
}
