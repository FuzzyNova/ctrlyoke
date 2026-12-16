import { useEffect } from "react";
import type { AltShortcutBinding } from "@root/types/DashboardConstants";
import {
  isAltShortcutLeftToFocus,
  matchesAltShortcut,
} from "@utils/altShortcuts";
import { useAnnouncerStore } from "@store/announcerStore";
import { useReadStepResponseStore } from "@store/readStepResponseStore";
import {
  announceLastResponse,
  listReadableStepOptions,
} from "./useOutputAnnouncer";

/** The "Read last response" shortcut, matched on `code` like the picker shortcuts. */
export const READ_LAST_RESPONSE_SHORTCUT = {
  code: "KeyL",
  letter: "L",
  shift: false,
  label: "Alt+L",
} as const satisfies AltShortcutBinding & { label: string };

/** Opens the "Read step response" picker; Alt+Shift+L, as Shift means "a step". */
export const READ_STEP_RESPONSE_SHORTCUT = {
  code: "KeyL",
  letter: "L",
  shift: true,
  label: "Alt+Shift+L",
} as const satisfies AltShortcutBinding & { label: string };

/** Open the step picker, or say why there is nothing to pick. */
export function openReadStepResponsePicker(): void {
  const options = listReadableStepOptions();
  if (options.length === 0) {
    useAnnouncerStore.getState().announce("No finished response to read yet.");
    return;
  }
  useReadStepResponseStore.getState().open(options);
}

/**
 * Global Alt+L: tell a screen reader the last finished response (see
 * dev/reference/KEYBOARD_SHORTCUTS.md). Fires from the prompt editor, so it
 * listens in the capture phase ahead of CodeMirror, and matches `code`
 * because Option+L on macOS reports "¬" in `key`. Alt+Shift+L opens a picker
 * of steps to read one of them. Left to a terminal, where
 * Alt+letter is a readline binding, and to an open modal.
 */
export function useReadLastResponseKeyHandler() {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const readsLast = matchesAltShortcut(e, READ_LAST_RESPONSE_SHORTCUT);
      if (!readsLast && !matchesAltShortcut(e, READ_STEP_RESPONSE_SHORTCUT)) {
        return;
      }
      if (isAltShortcutLeftToFocus(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (readsLast) announceLastResponse();
      else openReadStepResponsePicker();
    };

    window.addEventListener("keydown", handler, { capture: true });
    return () =>
      window.removeEventListener("keydown", handler, { capture: true });
  }, []);
}
