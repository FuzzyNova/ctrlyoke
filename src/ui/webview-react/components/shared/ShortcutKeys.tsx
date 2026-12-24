import React from "react";
import { ArrowBigUp } from "lucide-react";
import { Icon } from "./Icon";
import { LucideIcon } from "./LucideIcon";

const KEY_ICON_PX = 12;

/**
 * Keys whose symbol is the same on every platform's keyboards. Ctrl, Alt and
 * Option stay words: their symbols are only familiar on macOS.
 */
const KEY_ICONS: Readonly<Record<string, React.ReactNode>> = {
  Shift: <LucideIcon icon={ArrowBigUp} size={KEY_ICON_PX} />,
  Enter: <Icon name="newline" className="text-xs" />,
};

export interface ShortcutKeysProps {
  /** A label from `formatShortcut` and its siblings, e.g. "Alt+Shift+Enter". */
  shortcut: string;
}

/**
 * A compact shortcut for a narrow menu row, with Shift and Enter as icons.
 * Hidden from assistive technology: the control it belongs to announces the
 * shortcut through `aria-keyshortcuts`.
 */
export const ShortcutKeys: React.FC<ShortcutKeysProps> = ({ shortcut }) => (
  <kbd
    aria-hidden="true"
    className="inline-flex items-center text-xs text-description-fg bg-keybinding-bg px-1.5 py-0.5 rounded-sm font-mono whitespace-nowrap"
  >
    {shortcut.split("+").map((key, index) => (
      <React.Fragment key={key}>
        {index > 0 && "+"}
        {KEY_ICONS[key] ?? key}
      </React.Fragment>
    ))}
  </kbd>
);
