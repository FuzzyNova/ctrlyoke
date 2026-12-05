import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { isStandalone } from "@hooks/useVsCodeApi";
import { useClickOutside } from "@hooks/useClickOutside";
import { formatShortcut } from "@utils/platform";
import type { PopupPosition } from "@utils/dropdownUtils";
import { HEADER_BUTTON_SIZES } from "@/constants";
import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import { DropdownPortal } from "../shared/DropdownPortal";
import { NavHistoryControls } from "../shared/NavHistoryControls";
import { Icon } from "../shared/Icon";

type HeaderButtonSizes =
  (typeof HEADER_BUTTON_SIZES)[keyof typeof HEADER_BUTTON_SIZES];

interface HeaderOverflowMenuProps {
  /**
   * The header's Save · Undo/Redo group, the same element the wider layouts
   * show inline. It sits in the menu's top row, in the wide header's order.
   */
  actionControls: React.ReactNode;
  btnSize: HeaderButtonSizes;
}

/** Gap between the trigger and the popup, and the popup and the screen edge. */
const POPUP_GAP_PX = 4;

interface MenuRowProps {
  icon: string;
  label: string;
  title?: string;
  active?: boolean;
  onClick: () => void;
}

/**
 * A full-width row that opens one of the app's views. `aria-pressed` and the
 * selected-row styling (the same as CustomSelect's current option) stand in
 * for the wide header's highlighted toggle button.
 */
const MenuRow: React.FC<MenuRowProps> = ({
  icon,
  label,
  title,
  active = false,
  onClick,
}) => (
  <button
    type="button"
    className={`flex w-full min-h-(--cy-touch-target) items-center gap-2.5 px-3 text-left text-sm transition-colors ${
      active
        ? "bg-dropdown-selected-bg text-list-active-fg cy-dropdown-row-selected"
        : "cy-dropdown-row text-dropdown-fg hover:bg-list-hover-bg hover:text-list-highlight-fg"
    }`}
    onClick={onClick}
    title={title}
    aria-pressed={active}
  >
    <Icon name={icon} className="codicon-sm shrink-0" />
    <span className="min-w-0 flex-1 truncate">{label}</span>
  </button>
);

/**
 * The narrow header's ⋮ menu. On a phone-width layout the header keeps only
 * New, the workflow switcher and this button; everything else the wide header
 * shows beside them lives here:
 *
 *   [ Save │ Undo Redo │ Back Forward ]   ← the wide header's order; these keep the menu open
 *   ─────────────────────────────────
 *   Search history / Explore files / Global settings   ← each opens its view and closes the menu
 *
 * Undo, Redo, Back and Forward leave the menu open because they are tapped
 * several times in a row.
 */
export const HeaderOverflowMenu: React.FC<HeaderOverflowMenuProps> = ({
  actionControls,
  btnSize,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [popupPos, setPopupPos] = useState<PopupPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const popupId = useId();

  const isHistorySearchOpen = useUiStore((s) => s.isHistorySearchOpen);
  const globalSettingsOpen = useUiStore((s) => s.globalSettingsOpen);
  const toggleHistorySearch = useUiStore((s) => s.toggleHistorySearch);
  const toggleGlobalSettings = useUiStore((s) => s.toggleGlobalSettings);
  const workspaceViewerOpen = useWorkspaceViewerStore((s) => s.isOpen);
  const toggleWorkspaceViewer = useWorkspaceViewerStore((s) => s.toggle);

  const close = useCallback(() => setIsOpen(false), []);
  useClickOutside([triggerRef, popupRef], isOpen, close);

  // Anchor below the trigger, right edges aligned, then clamp once the popup's
  // real width is known so it never leaves the screen.
  const positionPopup = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const popupWidth = popupRef.current?.getBoundingClientRect().width ?? 0;
    setPopupPos({
      top: rect.bottom + POPUP_GAP_PX,
      left: Math.max(
        POPUP_GAP_PX,
        Math.min(
          rect.right - popupWidth,
          window.innerWidth - popupWidth - POPUP_GAP_PX
        )
      ),
      maxWidth: window.innerWidth - POPUP_GAP_PX * 2,
      maxHeight: Math.max(
        window.innerHeight - rect.bottom - POPUP_GAP_PX * 2,
        120
      ),
    });
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) {
      setPopupPos(null);
      return;
    }
    positionPopup();
  }, [isOpen, positionPopup]);

  // The first position is computed before the popup exists to be measured.
  useLayoutEffect(() => {
    if (isOpen && popupPos && popupRef.current) {
      const width = popupRef.current.getBoundingClientRect().width;
      const triggerRight =
        triggerRef.current?.getBoundingClientRect().right ?? 0;
      const expectedLeft = Math.max(
        POPUP_GAP_PX,
        Math.min(triggerRight - width, window.innerWidth - width - POPUP_GAP_PX)
      );
      if (Math.abs(expectedLeft - popupPos.left) > 0.5) positionPopup();
    }
  }, [isOpen, popupPos, positionPopup]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== KEYBOARD_KEYS.ESCAPE) return;
      event.stopPropagation();
      setIsOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("resize", positionPopup);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("resize", positionPopup);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [isOpen, positionPopup]);

  const runAndClose = (action: () => void) => () => {
    setIsOpen(false);
    action();
  };

  return (
    <>
      <div className={`cy-button-group ${btnSize.groupContainer}`}>
        <button
          ref={triggerRef}
          type="button"
          className={`control-button flex h-full self-stretch items-center justify-center ${btnSize.iconButton} rounded-none border-0 transition-colors ${
            isOpen
              ? "cy-contrast-active bg-btn-bg text-btn-fg hover:bg-btn-hover"
              : "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
          }`}
          onClick={() => setIsOpen((open) => !open)}
          title="More actions"
          aria-label="More actions"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-controls={isOpen ? popupId : undefined}
        >
          <Icon name="kebab-vertical" className={btnSize.icon} />
        </button>
      </div>

      <DropdownPortal
        ref={popupRef}
        id={popupId}
        isOpen={isOpen}
        popupPos={popupPos}
        role="dialog"
        ariaLabel="More actions"
        className="overflow-y-auto py-1"
      >
        <div className="flex items-center gap-2 px-2 pb-1.5 pt-0.5">
          {actionControls}
          <NavHistoryControls />
        </div>
        <div role="separator" className="mx-1 my-0.5 h-px bg-panel-border" />
        <MenuRow
          icon="search"
          label="Search history"
          title={`Search History (${formatShortcut("Ctrl", "Shift", "F")})`}
          active={isHistorySearchOpen}
          onClick={runAndClose(toggleHistorySearch)}
        />
        {isStandalone && (
          <MenuRow
            icon="files"
            label="Explore files and changes"
            active={workspaceViewerOpen}
            onClick={runAndClose(toggleWorkspaceViewer)}
          />
        )}
        <MenuRow
          icon="settings-gear"
          label="Global settings"
          active={globalSettingsOpen}
          onClick={runAndClose(toggleGlobalSettings)}
        />
      </DropdownPortal>
    </>
  );
};
