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
import { withPanelShortcutHint } from "@utils/platform";
import type { PopupPosition } from "@utils/dropdownUtils";
import { HEADER_BUTTON_SIZES } from "@/constants";
import {
  KEYBOARD_KEYS,
  PANEL_SHORTCUT_TARGETS,
} from "@root/types/DashboardConstants";
import { DropdownPortal } from "../shared/DropdownPortal";
import { NavHistoryControls } from "../shared/NavHistoryControls";
import { Icon } from "../shared/Icon";
import type { UpdateIndicator } from "@utils/updateDialogText";

type HeaderButtonSizes =
  (typeof HEADER_BUTTON_SIZES)[keyof typeof HEADER_BUTTON_SIZES];

interface HeaderOverflowMenuProps {
  /**
   * The header's Save · Undo/Redo group, the same element the wider layouts
   * show inline. It sits in the menu's top row, in the wide header's order.
   */
  actionControls: React.ReactNode;
  btnSize: HeaderButtonSizes;
  update: UpdateIndicator | null;
  onOpenUpdate: () => void;
}

/** Gap between the trigger and the popup, and the popup and the screen edge. */
const POPUP_GAP_PX = 4;

/** Unmounts just after the 220ms exit transition (WorkflowSwitcher's timing). */
const UNMOUNT_FALLBACK_MS = 320;
/** Slack so the clip does not cut off the popup's shadow once revealed. */
const SHADOW_BLEED_PX = 16;
const CLIP_REVEALED = `inset(0 -${SHADOW_BLEED_PX}px -${SHADOW_BLEED_PX}px -${SHADOW_BLEED_PX}px)`;
const CLIP_HIDDEN = `inset(0 -${SHADOW_BLEED_PX}px 100% -${SHADOW_BLEED_PX}px)`;

interface MenuRowProps {
  icon: string;
  iconClassName?: string;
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
  iconClassName = "",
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
    <Icon name={icon} className={`codicon-sm shrink-0 ${iconClassName}`} />
    <span className="min-w-0 flex-1 truncate">{label}</span>
  </button>
);

/**
 * The narrow header's … menu. On a phone-width layout the header keeps only
 * New, the workflow switcher and this button; everything else the wide header
 * shows beside them lives here:
 *
 *   [ Save │ Undo Redo │ Back Forward ]   ← the wide header's order; these keep the menu open
 *   ─────────────────────────────────
 *   Update / Search history / Files and changes / Settings   ← each opens its view and closes the menu
 *
 * Undo, Redo, Back and Forward leave the menu open because they are tapped
 * several times in a row.
 */
export const HeaderOverflowMenu: React.FC<HeaderOverflowMenuProps> = ({
  actionControls,
  btnSize,
  update,
  onOpenUpdate,
}) => {
  // `isOpen` is the logical state (trigger, Escape, outside click). The popup
  // stays mounted through the exit transition, so `isMounted` outlives it and
  // `isRevealed` drives the slide: hidden first, revealed once positioned.
  const [isOpen, setIsOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [isRevealed, setIsRevealed] = useState(false);
  const unmountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    if (isOpen) positionPopup();
  }, [isOpen, positionPopup]);

  useEffect(() => {
    if (unmountTimerRef.current) {
      clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
    if (isOpen) {
      setIsMounted(true);
      return;
    }
    setIsRevealed(false);
    unmountTimerRef.current = setTimeout(() => {
      unmountTimerRef.current = null;
      setIsMounted(false);
      setPopupPos(null);
    }, UNMOUNT_FALLBACK_MS);
    return () => {
      if (unmountTimerRef.current) clearTimeout(unmountTimerRef.current);
    };
  }, [isOpen]);

  // Wait two frames so the hidden state is painted before revealing; otherwise
  // the browser coalesces both styles and the menu pops in without sliding.
  useEffect(() => {
    if (!isOpen || !isMounted || !popupPos) return;
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setIsRevealed(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [isOpen, isMounted, popupPos]);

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

  // An update that is only available "is waiting" for the user.
  const moreLabel = !update
    ? "More actions"
    : update.busy || update.failed
      ? `More actions. ${update.label}.`
      : `More actions. ${update.label} is waiting.`;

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
          className={`control-button relative flex h-full self-stretch items-center justify-center ${btnSize.iconButton} rounded-none border-0 transition-colors ${
            isOpen
              ? "cy-contrast-active bg-btn-bg text-btn-fg hover:bg-btn-hover"
              : "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
          }`}
          onClick={() => setIsOpen((open) => !open)}
          title={moreLabel}
          aria-label={moreLabel}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-controls={isOpen ? popupId : undefined}
        >
          <Icon name="ellipsis" className={btnSize.icon} />
          {update?.failed ? (
            // A different shape, so a failure doesn't rest on color alone.
            <Icon
              name="error"
              className="codicon-xs absolute top-0.5 right-0.5 text-error-fg"
            />
          ) : (
            update && (
              <span
                aria-hidden="true"
                className={`absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-indicator-success ${update.busy ? "animate-pulse" : ""}`}
              />
            )
          )}
        </button>
      </div>

      <DropdownPortal
        ref={popupRef}
        id={popupId}
        isOpen={isMounted}
        popupPos={popupPos}
        role="dialog"
        ariaLabel="More actions"
        className={`cy-overflow-menu overflow-y-auto py-1 transition-[opacity,clip-path] ${
          isRevealed
            ? "duration-250 ease-out opacity-100"
            : "duration-220 ease-in opacity-0 pointer-events-none"
        }`}
        style={{ clipPath: isRevealed ? CLIP_REVEALED : CLIP_HIDDEN }}
      >
        <div className="flex items-center gap-2 px-2 pb-1.5 pt-0.5">
          {actionControls}
          <NavHistoryControls />
        </div>
        <div role="separator" className="mx-1 my-0.5 h-px bg-panel-border" />
        {update && (
          <MenuRow
            icon={update.icon}
            iconClassName={
              update.failed
                ? "text-error-fg"
                : update.spin
                  ? "animate-spin"
                  : ""
            }
            label={update.label}
            title={update.label}
            onClick={runAndClose(() => {
              // This row goes away; the dialog returns focus to the trigger.
              triggerRef.current?.focus({ preventScroll: true });
              onOpenUpdate();
            })}
          />
        )}
        <MenuRow
          icon="search"
          label="Search history"
          title={withPanelShortcutHint(
            "Search History",
            PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH
          )}
          active={isHistorySearchOpen}
          onClick={runAndClose(toggleHistorySearch)}
        />
        {isStandalone && (
          <MenuRow
            icon="files"
            label="Files and changes"
            title={withPanelShortcutHint(
              "Files and changes",
              PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER
            )}
            active={workspaceViewerOpen}
            onClick={runAndClose(toggleWorkspaceViewer)}
          />
        )}
        <MenuRow
          icon="settings-gear"
          label="Settings"
          title={withPanelShortcutHint(
            "Settings",
            PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS
          )}
          active={globalSettingsOpen}
          onClick={runAndClose(toggleGlobalSettings)}
        />
      </DropdownPortal>
    </>
  );
};
