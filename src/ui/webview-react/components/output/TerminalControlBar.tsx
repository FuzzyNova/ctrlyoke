import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { sendMessage } from "@messaging/sendMessage";
import {
  ContextMenu,
  contextMenuAnchorFor,
  type ContextMenuAnchor,
  type ContextMenuEntry,
} from "../shared/ContextMenu";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { MESSAGE_TYPES } from "@/types/messages";
import type {
  TerminalMobileBarLayout,
  TerminalShortcut,
} from "@root/types/CtrlYokeSettings";
import {
  TERMINAL_BAR_CTRL_ID,
  TERMINAL_BAR_ITEM_REGISTRY,
  reconcileTerminalBarLayout,
  type TerminalBarRegistryId,
} from "@root/utils/TerminalControlBarFormat";
import { terminalRegistry } from "../../terminalRegistry";

interface TerminalControlBarProps {
  workflowId: string;
  sessionId: string;
}

// Shared empty fallback: a fresh `[]` inside a selector is a new snapshot on
// every read, which loops `useSyncExternalStore` (React #185) for as long as
// neither settings source carries the list.
const EMPTY_SHORTCUTS: TerminalShortcut[] = [];
const EMPTY_BAR_LAYOUT: TerminalMobileBarLayout = {
  bar: [],
  popup: [],
  hidden: [],
};

/** Key height: the touch-target height on a touchscreen (see globals.css). */
const KEY_HEIGHT_CLASS = "h-8 pointer-coarse:h-(--cy-touch-target)";

type ResolvedTerminalBarItem =
  | { kind: "ctrl"; id: typeof TERMINAL_BAR_CTRL_ID }
  | {
      kind: "shortcut";
      id: string;
      label: string;
      sequence: string;
      glyph?: string;
    };

function resolveTerminalBarItem(
  id: string,
  customShortcuts: readonly TerminalShortcut[]
): ResolvedTerminalBarItem | null {
  if (id === TERMINAL_BAR_CTRL_ID) {
    return { kind: "ctrl", id: TERMINAL_BAR_CTRL_ID };
  }

  const registryItem = TERMINAL_BAR_ITEM_REGISTRY[id as TerminalBarRegistryId];
  if (registryItem) {
    return {
      kind: "shortcut",
      id,
      label: registryItem.label,
      sequence: registryItem.sequence,
      glyph: "glyph" in registryItem ? registryItem.glyph : undefined,
    };
  }

  const customShortcut = customShortcuts.find((shortcut) => shortcut.id === id);
  if (!customShortcut || !customShortcut.label.trim()) {
    return null;
  }

  return {
    kind: "shortcut",
    id,
    label: customShortcut.label,
    sequence: decodeEscapeSequence(customShortcut.sequence),
  };
}

function decodeEscapeSequence(input: string): string {
  return input.replace(
    /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|n|r|t|e|0|\\)/g,
    (_match, token: string) => {
      if (token.startsWith("x")) {
        return String.fromCharCode(Number.parseInt(token.slice(1), 16));
      }
      if (token.startsWith("u")) {
        return String.fromCharCode(Number.parseInt(token.slice(1), 16));
      }
      switch (token) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "e":
          return "\x1b";
        case "0":
          return "\x00";
        case "\\":
          return "\\";
        default:
          return token;
      }
    }
  );
}

function ctrlSequenceFromKey(key: string): string | null {
  if (key === " ") return "\x00";
  if (key.length !== 1) return null;
  const code = key.toUpperCase().charCodeAt(0);
  if (code < 64 || code > 95) return null;
  return String.fromCharCode(code - 64);
}

/**
 * Keeps focus in the terminal when a bar button or menu item is pressed.
 * Focus moves on mousedown (a tap's emulated one, too); on a phone, losing
 * it from xterm's textarea dismisses the on-screen keyboard, which reflows
 * the layout out from under the bar and its menu. Cancelling the mousedown
 * leaves focus where it was, and the click still fires.
 */
function keepTerminalFocus(event: React.MouseEvent): void {
  event.preventDefault();
}

export const TerminalControlBar: React.FC<TerminalControlBarProps> = ({
  workflowId,
  sessionId,
}) => {
  const [ctrlActive, setCtrlActive] = useState(false);
  // Where the "more shortcuts" menu is open. A tap opens it without taking
  // focus (keepInvokerFocus), so the on-screen keyboard stays up; opened from
  // the keyboard, it takes focus for arrow-key navigation.
  const [moreMenu, setMoreMenu] = useState<
    (ContextMenuAnchor & { keepInvokerFocus: boolean }) | null
  >(null);
  const moreOpen = moreMenu !== null;
  const barRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreWasOpenOnPointerDown = useRef(false);
  const customShortcuts = useSettingsStore(
    (s) =>
      s.fullGlobalSettings?.settings.terminal.mobileCustomShortcuts ??
      s.globalSettings.terminal?.mobileCustomShortcuts ??
      EMPTY_SHORTCUTS
  );
  const mobileBarLayout = useSettingsStore(
    (s) =>
      s.fullGlobalSettings?.settings.terminal.mobileBarLayout ??
      s.globalSettings.terminal?.mobileBarLayout ??
      EMPTY_BAR_LAYOUT
  );
  const globalSettingsOpen = useUiStore((s) => s.globalSettingsOpen);
  const toggleGlobalSettings = useUiStore((s) => s.toggleGlobalSettings);
  const setGlobalSettingsTab = useUiStore((s) => s.setGlobalSettingsTab);

  const usableCustomShortcuts = useMemo(
    () =>
      customShortcuts.filter(
        (shortcut) => shortcut.label.trim() && shortcut.sequence.trim()
      ),
    [customShortcuts]
  );

  const reconciledBarLayout = useMemo(
    () =>
      reconcileTerminalBarLayout(
        mobileBarLayout,
        customShortcuts.map((shortcut) => shortcut.id)
      ),
    [customShortcuts, mobileBarLayout]
  );

  const resolvedBarItems = useMemo(
    () =>
      reconciledBarLayout.bar
        .map((id) => resolveTerminalBarItem(id, usableCustomShortcuts))
        .filter((item): item is ResolvedTerminalBarItem => item !== null),
    [reconciledBarLayout, usableCustomShortcuts]
  );

  const resolvedPopupItems = useMemo(
    () =>
      reconciledBarLayout.popup
        .map((id) => resolveTerminalBarItem(id, usableCustomShortcuts))
        .filter(
          (
            item
          ): item is Extract<ResolvedTerminalBarItem, { kind: "shortcut" }> =>
            item !== null && item.kind === "shortcut"
        ),
    [reconciledBarLayout, usableCustomShortcuts]
  );

  // Hand focus back to the terminal only when a bar control took it, i.e. it
  // was activated from the keyboard. A pointer press never moves focus
  // (keepTerminalFocus), so a tap leaves it wherever it was: in the terminal
  // if the on-screen keyboard is up, elsewhere if not. Focusing the terminal
  // after a tap would be what collapses the editor on mobile (useMobileLayout
  // collapses it when an editable inside #output-section gains focus), and
  // that must only follow a tap on the terminal itself. Checked
  // synchronously: choosing a menu item unmounts the menu before the frame.
  const restoreTerminalFocus = useCallback(() => {
    const active = document.activeElement;
    // ContextMenu hands focus back to the "..." button, in the bar, before an
    // item's action runs.
    const barControlHasFocus =
      active instanceof Node && barRef.current?.contains(active);
    if (!barControlHasFocus) return;
    requestAnimationFrame(() =>
      terminalRegistry.get(workflowId, sessionId)?.term.focus()
    );
  }, [sessionId, workflowId]);

  const sendKey = useCallback(
    (sequence: string) => {
      sendMessage(MESSAGE_TYPES.TERMINAL_INPUT, {
        workflowId,
        sessionId,
        data: sequence,
      });
      restoreTerminalFocus();
      setCtrlActive(false);
      setMoreMenu(null);
    },
    [restoreTerminalFocus, sessionId, workflowId]
  );

  useEffect(() => {
    if (!ctrlActive) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const sequence = ctrlSequenceFromKey(event.key);
      setCtrlActive(false);
      if (!sequence) return;
      event.preventDefault();
      event.stopPropagation();
      sendMessage(MESSAGE_TYPES.TERMINAL_INPUT, {
        workflowId,
        sessionId,
        data: sequence,
      });
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [ctrlActive, sessionId, workflowId]);

  // The bar row scrolls horizontally, and `overflow-x: auto` forces
  // `overflow-y` to clip as well, so the menu is portaled out (ContextMenu),
  // right-aligned to the "..." button at the row's right edge and opening
  // above the bar when there is no room below it.
  const toggleMoreMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (moreWasOpenOnPointerDown.current || moreMenu) {
      moreWasOpenOnPointerDown.current = false;
      setMoreMenu(null);
      return;
    }
    setMoreMenu({
      ...contextMenuAnchorFor(event.currentTarget, { alignEnd: true }),
      // A pointer click has a detail count; Enter or Space on the button has 0.
      keepInvokerFocus: event.detail > 0,
    });
  };

  const openShortcutSettings = () => {
    setMoreMenu(null);
    setGlobalSettingsTab("terminal");
    if (!globalSettingsOpen) {
      toggleGlobalSettings();
    }
  };

  const moreMenuItems: ContextMenuEntry[] = [
    ...resolvedPopupItems.map((item) => ({
      label: item.label,
      icon: "blank",
      disabled: false,
      onClick: () => sendKey(item.sequence),
    })),
    { type: "divider" },
    {
      label: "Add shortcuts...",
      icon: "add",
      disabled: false,
      onClick: openShortcutSettings,
    },
  ];

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="Terminal keys"
      className="relative z-header cy-no-select w-full shrink-0 border-t border-panel-border"
      onMouseDown={keepTerminalFocus}
      style={{
        background:
          "color-mix(in srgb, var(--vscode-terminal-background, var(--vscode-editor-background)) 92%, transparent)",
      }}
    >
      <div className="flex items-center gap-1 overflow-x-auto scrollbar-hide px-1.5 py-1">
        {resolvedBarItems.map((item) =>
          item.kind === "ctrl" ? (
            <button
              key={item.id}
              type="button"
              className={`${KEY_HEIGHT_CLASS} min-w-12 px-2 rounded-sm border text-xs shrink-0 transition-colors ${
                ctrlActive
                  ? "border-focus-border text-foreground bg-list-active-bg"
                  : "border-panel-border text-description-fg bg-transparent hover:text-foreground hover:bg-toolbar-hover-bg"
              }`}
              aria-pressed={ctrlActive}
              onClick={() => {
                setCtrlActive((active) => !active);
                restoreTerminalFocus();
              }}
            >
              Ctrl
            </button>
          ) : (
            <button
              key={item.id}
              type="button"
              className={`${KEY_HEIGHT_CLASS} min-w-10 px-2 rounded-sm border border-panel-border text-xs text-description-fg bg-transparent hover:text-foreground hover:bg-toolbar-hover-bg shrink-0 transition-colors`}
              title={item.label}
              aria-label={item.label}
              onClick={() => sendKey(item.sequence)}
            >
              {item.glyph ?? item.label}
            </button>
          )
        )}

        {resolvedPopupItems.length > 0 && (
          <div className="ml-auto shrink-0">
            <button
              ref={moreButtonRef}
              type="button"
              className={`${KEY_HEIGHT_CLASS} min-w-10 px-2 rounded-sm border text-xs shrink-0 transition-colors ${
                moreOpen
                  ? "border-focus-border text-foreground bg-list-active-bg"
                  : "border-panel-border text-description-fg bg-transparent hover:text-foreground hover:bg-toolbar-hover-bg"
              }`}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              title="More shortcuts"
              aria-label="More shortcuts"
              onPointerDown={() => {
                moreWasOpenOnPointerDown.current = moreOpen;
              }}
              onClick={toggleMoreMenu}
            >
              ...
            </button>

            {moreMenu && (
              <ContextMenu
                {...moreMenu}
                label="More shortcuts"
                items={moreMenuItems}
                onClose={() => setMoreMenu(null)}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
};
