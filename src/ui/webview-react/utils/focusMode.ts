import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";

/** DOM id of `EditorSection`'s root, the step editor's whole panel. */
export const EDITOR_SECTION_ID = "editor-section";

/** Labels for the focus-mode toggle, shared by every surface that shows it. */
export const FOCUS_MODE_LABELS = {
  enter: "Focus mode (Esc to exit)",
  exit: "Exit focus mode",
} as const;

/**
 * Whether a keydown should leave focus mode: an Escape nothing else claimed,
 * pressed outside the step editor. Escape inside the editor belongs to the
 * editor (closing a completion list, a picker or the properties drawer), and
 * leaving focus mode mid-reply would hide what the user is typing against.
 */
export function shouldExitFocusModeOnKey(event: KeyboardEvent): boolean {
  if (event.key !== KEYBOARD_KEYS.ESCAPE || event.defaultPrevented) {
    return false;
  }
  const target = event.target;
  return !(
    target instanceof Element &&
    (target.closest(`#${EDITOR_SECTION_ID}`) ||
      target.closest('[data-app-view-drawer="open"]'))
  );
}
