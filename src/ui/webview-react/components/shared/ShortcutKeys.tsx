import React from "react";

/**
 * How a key is drawn, when not as its uppercased name. These are Unicode
 * characters, not icons, so they take the bold weight of the words beside
 * them. Option has a symbol because only macOS labels contain it; Alt and Ctrl
 * stay words, since their symbols are unfamiliar elsewhere.
 */
const KEY_SYMBOLS: Readonly<Record<string, string>> = {
  Option: "⌥",
  Shift: "⇧",
  Enter: "⏎",
};

export interface ShortcutKeysProps {
  /** A label from `formatShortcut` and its siblings, e.g. "Alt+Shift+Enter". */
  shortcut: string;
}

/**
 * A compact shortcut for a narrow menu row: bold keys joined by lighter plus
 * signs. It uses the UI font because monospace fonts squeeze the symbols into
 * one narrow cell. Hidden from assistive technology: the control it belongs to
 * announces the shortcut through `aria-keyshortcuts`. Hidden on touchscreens,
 * which rarely have a keyboard to press it on.
 */
export const ShortcutKeys: React.FC<ShortcutKeysProps> = ({ shortcut }) => (
  <kbd
    aria-hidden="true"
    className="inline-flex pointer-coarse:hidden items-center gap-0.5 font-[inherit] text-xs bg-keybinding-bg px-1.5 py-0.5 rounded-sm whitespace-nowrap"
  >
    {shortcut.split("+").map((key, index) => (
      <React.Fragment key={key}>
        {index > 0 && (
          <span className="font-normal text-description-fg opacity-70">+</span>
        )}
        <span className="font-bold">
          {KEY_SYMBOLS[key] ?? key.toUpperCase()}
        </span>
      </React.Fragment>
    ))}
  </kbd>
);
