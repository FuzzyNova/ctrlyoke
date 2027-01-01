import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { enabledMenuItems, moveMenuFocus } from "@utils/menuKeyboardNavigation";
import { visibleViewportBounds } from "@utils/visibleViewport";

export type ContextMenuItem = {
  label: string;
  icon: string;
  /** A CSS color for the icon, such as a color choice's swatch. */
  iconColor?: string;
  disabled: boolean;
  title?: string;
  description?: string;
  /**
   * Lines shown in full under the label, wrapped rather than clipped, so the
   * row grows to fit them. For text the menu is opened to read; a secondary
   * hint is a `description`.
   */
  detailLines?: readonly string[];
  disabledTitle?: string;
  /** Destructive (Delete): drawn in the error colour while enabled. */
  danger?: boolean;
  /**
   * Set for a toggle or one choice of several: a check marks it while true,
   * and it is announced as `menuitemcheckbox` (`menuitemradio` with `radio`).
   */
  checked?: boolean;
  radio?: boolean;
  onClick: () => void;
};

/** ARIA role of a menu row: a plain item, or a toggle or choice. */
function menuItemRole(item: ContextMenuItem | ContextMenuSubmenu): string {
  if (item.checked === undefined) return "menuitem";
  return item.radio ? "menuitemradio" : "menuitemcheckbox";
}

/** Accessible name of a row with text under its label; else its content. */
function menuItemAriaLabel(
  item: ContextMenuItem | ContextMenuSubmenu
): string | undefined {
  if (item.detailLines?.length) {
    return `${item.label}: ${item.detailLines.join(", ")}`;
  }
  return item.description ? `${item.label} ${item.description}` : undefined;
}

export type ContextMenuHeading = {
  type: "heading";
  label: string;
  disabled?: never;
};

export type ContextMenuDivider = {
  type: "divider";
};

/**
 * An item that opens a nested list in place of the menu's own items, with a
 * Back row above it. Drilling in rather than flying out to the side works the
 * same with a mouse, a keyboard and a tap on a narrow phone screen.
 */
export type ContextMenuSubmenu = Omit<ContextMenuItem, "onClick"> & {
  submenu: ContextMenuEntry[];
};

export type ContextMenuEntry =
  | ContextMenuItem
  | ContextMenuSubmenu
  | ContextMenuDivider
  | ContextMenuHeading;

export type ContextMenuState = {
  /** Left edge of the menu (its right edge with `alignEnd`). */
  x: number;
  /** Top edge of the menu. */
  y: number;
  /** `x` is the menu's right edge, for a trigger at the right of a row. */
  alignEnd?: boolean;
  /**
   * Bottom edge for the menu when it does not fit below `y`: the top of the
   * trigger it hangs from, so it opens above the trigger instead of being
   * clamped over it. Set by {@link contextMenuAnchorFor}.
   */
  flipAboveY?: number;
  items: ContextMenuEntry[];
  /** Accessible name of the menu; defaults to {@link DEFAULT_MENU_LABEL}. */
  label?: string;
  /**
   * Leave focus where it is instead of moving it into the menu, and keep taps
   * on the menu from taking it. Set when a long press opens the menu over a
   * text editor: on a phone, moving focus out of the editor dismisses the
   * on-screen keyboard, which reflows the layout out from under the menu.
   */
  keepInvokerFocus?: boolean;
};

type ContextMenuProps = ContextMenuState & { onClose: () => void };

/** Where a menu opens: the position fields of {@link ContextMenuState}. */
export type ContextMenuAnchor = Pick<
  ContextMenuState,
  "x" | "y" | "alignEnd" | "flipAboveY"
>;

const DEFAULT_MENU_LABEL = "Context menu";
const MENU_ANCHOR_GAP = 2;
const VIEWPORT_MARGIN = 4;

/**
 * Position for a menu opened from a trigger button: just below it, or just
 * above it when there is no room below, left-aligned with it (right-aligned
 * with `alignEnd`, for a trigger at the right of a row).
 */
export function contextMenuAnchorFor(
  trigger: Element,
  { alignEnd = false }: { alignEnd?: boolean } = {}
): ContextMenuAnchor {
  const rect = trigger.getBoundingClientRect();
  return {
    x: alignEnd ? rect.right : rect.left,
    y: rect.bottom + MENU_ANCHOR_GAP,
    alignEnd: alignEnd || undefined,
    flipAboveY: rect.top - MENU_ANCHOR_GAP,
  };
}

export function isDividerEntry(
  item: ContextMenuEntry
): item is ContextMenuDivider {
  return "type" in item && item.type === "divider";
}

export function isSubmenuEntry(
  item: ContextMenuEntry
): item is ContextMenuSubmenu {
  return "submenu" in item;
}

const MENU_ITEM_CLASS =
  "cy-dropdown-row flex items-center gap-1.5 w-full px-2.5 py-1 text-xs text-left transition-colors focus-visible:bg-toolbar-hover-bg";
const MENU_ITEM_ENABLED_CLASS =
  "text-foreground hover:bg-toolbar-hover-bg cursor-pointer";
const MENU_ITEM_DANGER_CLASS =
  "text-error-fg hover:bg-toolbar-hover-bg cursor-pointer";
const MENU_ITEM_DISABLED_CLASS =
  "text-description-fg cursor-not-allowed opacity-50";

/**
 * Fixed-position context menu rendered into document.body via portal.
 *
 * Close behaviour: a `pointerdown` listener on `document` closes the menu when
 * the user clicks or right-clicks anywhere outside it. `pointerdown` fires
 * before `contextmenu`, so right-clicking another item will close this menu
 * first, then the item's own `onContextMenu` handler opens a new one.
 *
 * Clicks *inside* the menu stop `pointerdown` propagation so the document
 * listener doesn't fire and menu-item `click` events still reach their handler.
 *
 * Positioning: the menu is rendered hidden on the first paint so its actual
 * dimensions can be measured, then capped to and clamped within the visible
 * viewport (clear of the on-screen keyboard and the home indicator) before
 * becoming visible. A menu taller than that scrolls.
 *
 * Keyboard: follows the WAI-ARIA menu pattern. The first enabled item takes
 * focus once the menu is visible; ArrowUp/ArrowDown wrap through the enabled
 * items and Home/End jump to the ends. Escape, Tab and choosing an item return
 * focus to whatever held it when the menu opened, before the item's action
 * runs — editor actions such as Cut depend on the editor having focus again.
 * With `keepInvokerFocus` the menu takes no focus at all (see that prop), so
 * typing goes to the editor behind it and closes the menu like a click outside;
 * a resize of the window or visual viewport closes it: if the on-screen
 * keyboard closes anyway, the menu's fixed position no longer points at the
 * editor it was opened on. Menus that take focus can't close on resize, since
 * taking focus is itself what dismisses the keyboard; they are placed again in
 * the new space instead.
 */
export function ContextMenu({
  x,
  y,
  alignEnd = false,
  flipAboveY,
  items,
  label = DEFAULT_MENU_LABEL,
  keepInvokerFocus = false,
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [invoker] = useState(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  );
  // The submenus drilled into, outermost first; empty shows `items`.
  const [openSubmenus, setOpenSubmenus] = useState<ContextMenuSubmenu[]>([]);
  const openSubmenu = openSubmenus[openSubmenus.length - 1] as
    ContextMenuSubmenu | undefined;
  const visibleItems = openSubmenu?.submenu ?? items;

  const updatePosition = useCallback(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const visible = visibleViewportBounds();
    const minX = visible.left + VIEWPORT_MARGIN;
    const maxX = visible.right - VIEWPORT_MARGIN;
    const minY = visible.top + VIEWPORT_MARGIN;
    const maxY = visible.bottom - VIEWPORT_MARGIN;
    // Set before measuring, so the height is the one the menu will have.
    menu.style.maxHeight = `${Math.max(0, maxY - minY)}px`;
    const { width, height } = menu.getBoundingClientRect();
    const left = alignEnd ? x - width : x;
    const fitsBelow = y + height <= maxY;
    const fitsAbove = flipAboveY !== undefined && flipAboveY - height >= minY;
    const top = !fitsBelow && fitsAbove ? flipAboveY - height : y;
    setPos({
      x: Math.max(minX, Math.min(left, maxX - width)),
      y: Math.max(minY, Math.min(top, maxY - height)),
    });
  }, [x, y, alignEnd, flipAboveY]);

  // Re-measured on every drill in or out: a submenu is usually a different
  // size, and the menu must stay inside the viewport either way.
  useLayoutEffect(updatePosition, [updatePosition, openSubmenus]);

  // A `visibility: hidden` element cannot take focus, so wait for the
  // measured position before focusing the first item.
  const isVisible = pos !== null;
  useEffect(() => {
    if (!isVisible || !menuRef.current || keepInvokerFocus) return;
    enabledMenuItems(menuRef.current)[0]?.focus({ preventScroll: true });
  }, [isVisible, keepInvokerFocus, openSubmenus]);

  const enterSubmenu = (submenu: ContextMenuSubmenu) =>
    setOpenSubmenus((open) => [...open, submenu]);
  const leaveSubmenu = () => setOpenSubmenus((open) => open.slice(0, -1));

  const restoreFocusAndClose = useCallback(() => {
    if (invoker?.isConnected && invoker !== document.body) {
      invoker.focus({ preventScroll: true });
    }
    onClose();
  }, [invoker, onClose]);

  // Escape still closes when focus never reached the menu (every item
  // disabled); keys pressed inside it are handled by `handleMenuKeyDown`.
  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === KEYBOARD_KEYS.ESCAPE) onClose();
    };
    // Typing in the editor that kept focus. Both events are needed: an editor can
    // handle a key itself, which cancels its `beforeinput`, and dictation and
    // keyboard suggestions send no key. Capture, so the editor can't stop them.
    const onTyping = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    const typingEvents = keepInvokerFocus ? ["keydown", "beforeinput"] : [];
    const onResize = keepInvokerFocus ? close : updatePosition;
    const resizeTargets: EventTarget[] = [
      window,
      ...(window.visualViewport ? [window.visualViewport] : []),
    ];
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    typingEvents.forEach((type) =>
      document.addEventListener(type, onTyping, true)
    );
    resizeTargets.forEach((t) => t.addEventListener("resize", onResize));
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
      typingEvents.forEach((type) =>
        document.removeEventListener(type, onTyping, true)
      );
      resizeTargets.forEach((t) => t.removeEventListener("resize", onResize));
    };
  }, [onClose, keepInvokerFocus, updatePosition]);

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === KEYBOARD_KEYS.ESCAPE || e.key === KEYBOARD_KEYS.TAB) {
      e.preventDefault();
      e.stopPropagation();
      restoreFocusAndClose();
      return;
    }
    if (e.key === KEYBOARD_KEYS.ARROW_LEFT && openSubmenu) {
      e.preventDefault();
      leaveSubmenu();
      return;
    }
    moveMenuFocus(e, e.currentTarget);
  };

  return createPortal(
    <div
      ref={menuRef}
      style={{
        position: "fixed",
        top: pos?.y ?? y,
        left: pos?.x ?? x,
        zIndex: 9999,
        visibility: pos ? "visible" : "hidden",
      }}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      // cy-no-select: the menu is portaled to body, outside any chrome that
      // carries the class, and the long press that opened it otherwise lands
      // in an iOS text selection of the item labels.
      className="context-menu cy-no-select bg-editor-bg border border-panel-border rounded-sm shadow-lg py-0.5 min-w-[160px] max-w-[min(24rem,calc(100vw-8px))] overflow-y-auto outline-none"
      onKeyDown={handleMenuKeyDown}
      onPointerDown={(e) => e.stopPropagation()}
      // Focus moves on mousedown (a tap's emulated one, too); cancelling it
      // keeps the editor focused, and the click still fires.
      onMouseDown={keepInvokerFocus ? (e) => e.preventDefault() : undefined}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {openSubmenu && (
        <>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-label={`Back from ${openSubmenu.label}`}
            className={`${MENU_ITEM_CLASS} ${MENU_ITEM_ENABLED_CLASS} font-semibold`}
            onClick={leaveSubmenu}
          >
            <Icon name="codicon-chevron-left" />
            {openSubmenu.label}
          </button>
          <div role="separator" className="h-px my-0.5 mx-1 bg-panel-border" />
        </>
      )}
      {visibleItems.map((item, i) =>
        isDividerEntry(item) ? (
          <div
            key={i}
            role="separator"
            className="h-px my-0.5 mx-1 bg-panel-border"
          />
        ) : "type" in item && item.type === "heading" ? (
          <div
            key={i}
            role="presentation"
            className="px-2.5 py-1 text-xxs uppercase text-description-fg"
          >
            {item.label}
          </div>
        ) : (
          <button
            key={i}
            type="button"
            role={menuItemRole(item)}
            aria-checked={item.checked}
            tabIndex={-1}
            aria-haspopup={isSubmenuEntry(item) ? "menu" : undefined}
            aria-label={menuItemAriaLabel(item)}
            className={`${MENU_ITEM_CLASS} ${
              item.disabled
                ? MENU_ITEM_DISABLED_CLASS
                : "danger" in item && item.danger
                  ? MENU_ITEM_DANGER_CLASS
                  : MENU_ITEM_ENABLED_CLASS
            }`}
            disabled={item.disabled}
            title={
              item.description
                ? [
                    item.disabled ? item.disabledTitle : item.title,
                    item.description,
                  ]
                    .filter(Boolean)
                    .join(" — ")
                : item.disabled
                  ? item.disabledTitle
                  : item.title
            }
            onKeyDown={
              isSubmenuEntry(item)
                ? (e) => {
                    if (e.key !== KEYBOARD_KEYS.ARROW_RIGHT) return;
                    e.preventDefault();
                    e.stopPropagation();
                    enterSubmenu(item);
                  }
                : undefined
            }
            onClick={() => {
              if (item.disabled) return;
              if (isSubmenuEntry(item)) {
                enterSubmenu(item);
                return;
              }
              restoreFocusAndClose();
              item.onClick();
            }}
          >
            <Icon
              name={item.icon}
              style={item.iconColor ? { color: item.iconColor } : undefined}
            />
            {item.detailLines?.length ? (
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.label}</span>
                {item.detailLines.map((line, lineIndex) => (
                  <span
                    key={lineIndex}
                    className="block wrap-break-word text-description-fg"
                  >
                    {line}
                  </span>
                ))}
              </span>
            ) : item.description ? (
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.label}</span>
                <span className="block truncate text-description-fg">
                  {item.description}
                </span>
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            )}
            {item.checked && !isSubmenuEntry(item) && (
              <Icon name="codicon-check" />
            )}
            {isSubmenuEntry(item) && <Icon name="codicon-chevron-right" />}
          </button>
        )
      )}
    </div>,
    document.body
  );
}
