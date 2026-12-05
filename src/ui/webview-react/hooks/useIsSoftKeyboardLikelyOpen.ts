import { useEffect, useState } from "react";
import { isEditableElement } from "@utils/domFocus";
import { useMediaQuery } from "@hooks/useMediaQuery";

/** Input types that take focus without bringing up a text keyboard. */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function bringsUpKeyboard(element: Element | null): boolean {
  if (!(element instanceof HTMLElement) || !isEditableElement(element)) {
    return false;
  }
  return !(
    element instanceof HTMLInputElement &&
    NON_TEXT_INPUT_TYPES.has(element.type)
  );
}

/**
 * Whether the on-screen keyboard is probably up: a touch-first device
 * (`pointer: coarse`) with a text field, CodeMirror editor or terminal focused.
 *
 * Browsers expose no reliable "keyboard open" signal (iOS reports only a
 * shrunken visual viewport, and only on some versions), so this reads focus
 * instead. It is for hiding chrome that would otherwise sit between the
 * content and the keyboard — never for anything correctness depends on.
 * With a mouse (a narrow VS Code panel, a desktop browser) it is always false.
 */
export function useIsSoftKeyboardLikelyOpen(): boolean {
  const isCoarsePointer = useMediaQuery("(pointer: coarse)");
  const [textFocused, setTextFocused] = useState(() =>
    bringsUpKeyboard(document.activeElement)
  );

  useEffect(() => {
    if (!isCoarsePointer) return;
    const sync = () => setTextFocused(bringsUpKeyboard(document.activeElement));
    sync();
    // focusout fires before focus lands on the next element, so re-read on
    // the next task rather than trusting the event's own target.
    const syncSoon = () => window.setTimeout(sync, 0);
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", syncSoon);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", syncSoon);
    };
  }, [isCoarsePointer]);

  return isCoarsePointer && textFocused;
}
