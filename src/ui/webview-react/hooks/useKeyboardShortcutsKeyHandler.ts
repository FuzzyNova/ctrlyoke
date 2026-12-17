import { useEffect } from "react";
import type { AltShortcutBinding } from "@root/types/DashboardConstants";
import { useKeyboardShortcutsStore } from "@store/keyboardShortcutsStore";
import {
  isAltShortcutLeftToFocus,
  matchesAltShortcut,
} from "@utils/altShortcuts";

/**
 * Opens the keyboard shortcuts list. Q is for "quick reference": every
 * letter that suits a mnemonic is taken, and a symbol such as `/` sits on a
 * different key on non-US layouts, where `e.code` would not match it.
 */
export const SHOW_KEYBOARD_SHORTCUTS_SHORTCUT = {
  code: "KeyQ",
  letter: "Q",
  shift: false,
  label: "Alt+Q",
} as const satisfies AltShortcutBinding & { label: string };

/**
 * Global Alt+Q: open the keyboard shortcuts dialog. Fires from the prompt
 * editor (capture phase), and is left to a terminal and to an open modal like
 * the other Alt shortcuts, so it never stacks a second dialog.
 */
export function useKeyboardShortcutsKeyHandler() {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!matchesAltShortcut(e, SHOW_KEYBOARD_SHORTCUTS_SHORTCUT)) return;
      if (isAltShortcutLeftToFocus(e)) return;
      e.preventDefault();
      e.stopPropagation();
      useKeyboardShortcutsStore.getState().open();
    };

    window.addEventListener("keydown", handler, { capture: true });
    return () =>
      window.removeEventListener("keydown", handler, { capture: true });
  }, []);
}
