import { BUTTON_VARIANTS, KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import React, { useState, useRef, useEffect, useCallback } from "react";
import { useIsMobile } from "@hooks/useMediaQuery";
import { useLongPress } from "@hooks/useLongPress";
import { useClickOutside } from "@hooks/useClickOutside";
import { useAnchoredPopupPosition } from "@hooks/useAnchoredPopupPosition";
import { DropdownPortal } from "./DropdownPortal";
import { Icon } from "./Icon";
import { EDITOR_BUTTON_SIZES, HEADER_BUTTON_SIZES } from "@/constants";
import type { AnchoredPopupPlacement } from "@hooks/useAnchoredPopupPosition";

/**
 * Appended to the main button's tooltip when the chevron trigger is collapsed
 * away, so the only remaining way into the menu is still discoverable.
 */
const MENU_GESTURE_HINT = "Right-click or press and hold for more options";
const MENU_PLACEMENTS = {
  TOP: "top",
  BOTTOM: "bottom",
} as const satisfies Record<string, AnchoredPopupPlacement>;
const DEFAULT_MENU_PLACEMENT = MENU_PLACEMENTS.BOTTOM;
const DEFAULT_BUTTON_SIZE = "header" as const;
const COMPACT_BUTTON_SIZE = "compact" as const;

export interface SplitButtonOption {
  label: string;
  value: string;
  /** The optional opener is supplied by SplitButton for focus restoration. */
  onClick: (opener?: HTMLButtonElement | null) => void;
  icon?: React.ReactNode;
  shortcut?: string;
  disabled?: boolean;
  divider?: boolean;
  title?: string;
}

export interface SplitButtonProps {
  /** Label for the main button */
  mainLabel: React.ReactNode;
  /** Action when main button is clicked */
  mainAction: () => void;
  /** Dropdown menu options */
  options: SplitButtonOption[];
  /** Button style variant */
  variant?: (typeof BUTTON_VARIANTS)[keyof typeof BUTTON_VARIANTS];
  /** Whether the entire split button is disabled */
  disabled?: boolean;
  /** Whether only the main button is disabled (dropdown still works) */
  mainDisabled?: boolean;
  /** Whether only the dropdown is disabled */
  dropdownDisabled?: boolean;
  /** Title/tooltip for main button */
  mainTitle?: string;
  /** Title/tooltip for dropdown button */
  dropdownTitle?: string;
  /** Additional className for the container */
  className?: string;
  /** Icon to show in dropdown button (default: chevron-down) */
  dropdownIcon?: React.ReactNode;
  /** Badge content to show in dropdown button */
  badge?: React.ReactNode;
  /** Aria label for dropdown button */
  dropdownAriaLabel?: string;
  /** Explicit accessible name for the primary button */
  mainAriaLabel?: string;
  /** Additional className for the primary button */
  mainClassName?: string;
  /** Additional className for the dropdown trigger */
  dropdownClassName?: string;
  /** Button size variant; header preserves the existing responsive sizing. */
  size?: typeof DEFAULT_BUTTON_SIZE | typeof COMPACT_BUTTON_SIZE;
  /** Whether the menu opens above or below the button group. */
  menuPlacement?: AnchoredPopupPlacement;
  /**
   * Collapse the control to its main button alone: the separator and chevron
   * trigger are not rendered, and the menu is reached by right-click, press
   * and hold, `ArrowDown`, or the platform context-menu key. Use it where the
   * ~26px the chevron costs matters more than its click affordance — a narrow
   * header row or editor footer. Those gestures work at *every* width, so the
   * chevron teaches the menu exists where there is room and the same gesture
   * keeps working where there is not.
   *
   * The caller decides, because a split button is content-sized and so cannot
   * measure the space it is competing for; measure the row that holds it
   * (`useElementNarrow`) or the viewport (`useIsMobile`) instead.
   */
  hideMenuButton?: boolean;
  /**
   * Open the menu from outside, as if by keyboard: each new nonzero value
   * focuses the button that opens the menu and highlights the first enabled
   * item. A keyboard shortcut handled elsewhere (the prompt editor's
   * `Alt+Enter`) uses it when the menu holds the choice it needs.
   */
  menuOpenRequest?: number;
}

export const SplitButton: React.FC<SplitButtonProps> = ({
  mainLabel,
  mainAction,
  options,
  variant = BUTTON_VARIANTS.PRIMARY,
  disabled = false,
  mainDisabled = false,
  dropdownDisabled = false,
  mainTitle,
  dropdownTitle,
  className = "",
  dropdownIcon,
  badge,
  dropdownAriaLabel = "More options",
  mainAriaLabel,
  mainClassName = "",
  dropdownClassName = "",
  size = DEFAULT_BUTTON_SIZE,
  menuPlacement = DEFAULT_MENU_PLACEMENT,
  hideMenuButton = false,
  menuOpenRequest = 0,
}) => {
  const isMobile = useIsMobile();
  const btnSizes =
    size === COMPACT_BUTTON_SIZE
      ? EDITOR_BUTTON_SIZES.compact
      : isMobile
        ? HEADER_BUTTON_SIZES.touch
        : HEADER_BUTTON_SIZES.default;
  const [isOpen, setIsOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonGroupRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Track whether the dropdown was opened via keyboard so we only
  // auto-focus the first item for keyboard navigation (not mouse clicks).
  const openedWithKeyboardRef = useRef(false);
  // A long press fires while the finger is still down; the browser then
  // synthesises a click on lift, which would run the main action on top of the
  // menu that same press just opened.
  const suppressNextClickRef = useRef(false);

  const menuDisabled = disabled || dropdownDisabled;
  // Whichever button currently opens the menu: the focus-restoration opener
  // handed to option callbacks, and where focus returns on Escape.
  const getMenuAnchor = useCallback(
    () => (hideMenuButton ? mainRef.current : triggerRef.current),
    [hideMenuButton]
  );

  const [popupPos] = useAnchoredPopupPosition(
    buttonGroupRef,
    isOpen,
    menuPlacement,
    "200px"
  );
  // The menu is not in the DOM until its position is measured, so the
  // focus effect below has to re-run once it mounts. Depend on this boolean
  // rather than on `popupPos` itself: every scroll and resize re-measures and
  // hands back a fresh object, which would re-run the effect and yank keyboard
  // focus back to the first item mid-navigation.
  const isMenuMounted = popupPos !== null;

  // Browsers dispatch no pointer events on a disabled control, so in collapsed
  // mode a disabled main action would take its own menu down with it. Keep the
  // button enabled and refuse the action instead.
  const collapsedMainOnlyDisabled =
    hideMenuButton && mainDisabled && !disabled && !dropdownDisabled;
  const mainActionDisabled = disabled || mainDisabled;
  const mainButtonDisabled = mainActionDisabled && !collapsedMainOnlyDisabled;

  const closeMenu = useCallback(() => {
    setIsOpen(false);
    setFocusedIndex(-1);
  }, []);

  // The menu is portaled outside containerRef, so include its ref in the
  // inside-click set.
  useClickOutside([containerRef, dropdownRef], isOpen, closeMenu);

  // Focus management when dropdown opens - only auto-highlight first item
  // when opened via keyboard (arrow/enter), not on mouse click.
  useEffect(() => {
    if (isOpen && dropdownRef.current && openedWithKeyboardRef.current) {
      const firstEnabled = options.findIndex(
        (opt) => !opt.disabled && !opt.divider
      );
      setFocusedIndex(firstEnabled >= 0 ? firstEnabled : -1);
    }
  }, [isOpen, options, isMenuMounted]);

  // Focus moves to the menu's own button so the group's key handling (arrows,
  // Enter, Escape back to that button) works exactly as after ArrowDown.
  const lastMenuOpenRequestRef = useRef(menuOpenRequest);
  useEffect(() => {
    if (menuOpenRequest === lastMenuOpenRequestRef.current) return;
    lastMenuOpenRequestRef.current = menuOpenRequest;
    if (menuOpenRequest === 0 || menuDisabled) return;
    getMenuAnchor()?.focus();
    openedWithKeyboardRef.current = true;
    setIsOpen(true);
  }, [menuOpenRequest, menuDisabled, getMenuAnchor]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!isOpen) {
        if (menuDisabled) return;
        // Enter/Space belong to whichever button has focus — intercepting them
        // group-wide swallowed the main button's own activation, since
        // preventDefault on keydown cancels the synthesised click. ArrowDown is
        // the group-wide "open the menu" key, and is the only way in from the
        // main button once the chevron is collapsed away.
        const fromTrigger = e.target === triggerRef.current;
        const opensMenu =
          e.key === KEYBOARD_KEYS.ARROW_DOWN ||
          (fromTrigger && (e.key === KEYBOARD_KEYS.ENTER || e.key === " "));
        if (!opensMenu) return;
        e.preventDefault();
        openedWithKeyboardRef.current = true;
        setIsOpen(true);
        return;
      }

      const enabledOptions = options
        .map((opt, idx) => ({ opt, idx }))
        .filter(({ opt }) => !opt.disabled && !opt.divider);

      switch (e.key) {
        case KEYBOARD_KEYS.ARROW_DOWN:
          e.preventDefault();
          {
            const currentPos = enabledOptions.findIndex(
              ({ idx }) => idx === focusedIndex
            );
            const nextPos = (currentPos + 1) % enabledOptions.length;
            setFocusedIndex(enabledOptions[nextPos].idx);
          }
          break;

        case KEYBOARD_KEYS.ARROW_UP:
          e.preventDefault();
          {
            const currentPos = enabledOptions.findIndex(
              ({ idx }) => idx === focusedIndex
            );
            const prevPos =
              (currentPos - 1 + enabledOptions.length) % enabledOptions.length;
            setFocusedIndex(enabledOptions[prevPos].idx);
          }
          break;

        case KEYBOARD_KEYS.ENTER:
        case " ":
          e.preventDefault();
          if (focusedIndex >= 0 && !options[focusedIndex]?.disabled) {
            options[focusedIndex].onClick(getMenuAnchor());
            setIsOpen(false);
            setFocusedIndex(-1);
            getMenuAnchor()?.focus();
          }
          break;

        case KEYBOARD_KEYS.ESCAPE:
          e.preventDefault();
          setIsOpen(false);
          setFocusedIndex(-1);
          getMenuAnchor()?.focus();
          break;

        case KEYBOARD_KEYS.TAB:
          setIsOpen(false);
          setFocusedIndex(-1);
          break;
      }
    },
    [isOpen, options, focusedIndex, menuDisabled, getMenuAnchor]
  );

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    handleKeyDown(e);
    e.stopPropagation();
  };

  const handleOptionClick = (option: SplitButtonOption) => {
    if (option.disabled) return;
    option.onClick(getMenuAnchor());
    setIsOpen(false);
    setFocusedIndex(-1);
  };

  const toggleDropdown = (e: React.MouseEvent) => {
    e.stopPropagation();
    openedWithKeyboardRef.current = false;
    if (!isOpen) {
      setFocusedIndex(-1);
    }
    setIsOpen(!isOpen);
  };

  /** Right-click / press-and-hold entry point — always opens, never toggles. */
  const openMenuFromGesture = useCallback(() => {
    if (menuDisabled) return;
    openedWithKeyboardRef.current = false;
    setFocusedIndex(-1);
    setIsOpen(true);
  }, [menuDisabled]);

  const handleLongPress = useCallback(() => {
    suppressNextClickRef.current = true;
    openMenuFromGesture();
  }, [openMenuFromGesture]);

  const longPressHandlers = useLongPress(menuDisabled ? null : handleLongPress);

  const handleContextMenu = (e: React.MouseEvent) => {
    if (menuDisabled) return;
    // Also covers the keyboard context-menu gesture (Menu key / Shift+F10),
    // which browsers deliver as a contextmenu event.
    e.preventDefault();
    e.stopPropagation();
    openMenuFromGesture();
  };

  const handleMainClick = () => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    // A deliberate click on the main button while its own menu is open should
    // dismiss the menu rather than leave it hanging over the result.
    setIsOpen(false);
    if (mainActionDisabled) return;
    mainAction();
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    // A fresh gesture: whatever the previous one suppressed is spent.
    suppressNextClickRef.current = false;
    longPressHandlers.onTouchStart(e);
  };

  // Button classes based on variant
  const baseButtonClass =
    "inline-flex items-center justify-center transition-colors focus:outline-hidden focus-visible:ring-1";
  const variantClass =
    variant === BUTTON_VARIANTS.PRIMARY
      ? "bg-btn-bg text-btn-fg hover:bg-btn-hover"
      : "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover";
  // Separator outer div: background matches button so padding area is invisible,
  // text color set so the inner div's bg-current inherits the right foreground.
  // Mirrors VS Code's formula: transparent(buttonForeground, 0.4)
  const separatorClass =
    variant === BUTTON_VARIANTS.PRIMARY
      ? "bg-btn-bg text-btn-fg"
      : "bg-btn-secondary-bg text-btn-secondary-fg";
  const disabledClass = "opacity-50 cursor-not-allowed";

  const badgeElement = badge ? (
    <span className="text-xxs font-semibold bg-badge-bg text-badge-fg rounded-full px-1.5 py-0.5 min-w-[16px] text-center mr-1">
      {badge}
    </span>
  ) : null;

  const collapsedTitle = mainTitle
    ? `${mainTitle}
${MENU_GESTURE_HINT}`
    : MENU_GESTURE_HINT;

  const defaultChevron = <Icon name="chevron-down" className="text-xs" />;

  const menuItems = options.map((option, index) =>
    option.divider ? (
      <div
        key={`divider-${index}`}
        className="border-t border-dropdown-border my-1"
      />
    ) : (
      <button
        key={option.value}
        type="button"
        role="option"
        aria-selected={focusedIndex === index}
        onClick={() => handleOptionClick(option)}
        disabled={option.disabled}
        title={option.title}
        // The shortcut is announced as one, not read into the item's name.
        aria-keyshortcuts={option.shortcut}
        className={`cy-dropdown-row w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between gap-2 ${
          option.disabled
            ? "opacity-50 cursor-not-allowed text-disabled-fg"
            : "text-dropdown-fg hover:bg-list-hover-bg hover:text-list-highlight-fg cursor-pointer"
        } ${focusedIndex === index ? "bg-dropdown-selected-bg text-list-active-fg cy-dropdown-row-selected" : ""}`}
      >
        {option.icon && <span className="shrink-0">{option.icon}</span>}
        {/* The shortcut sits below the label: beside it, a long combination
            squeezes the label into wrapping. */}
        <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          <span>{option.label}</span>
          {option.shortcut && (
            <kbd
              aria-hidden="true"
              className="text-xs text-description-fg bg-keybinding-bg px-1.5 py-0.5 rounded-sm font-mono whitespace-nowrap"
            >
              {option.shortcut}
            </kbd>
          )}
        </span>
      </button>
    )
  );

  return (
    /* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- keyboard handler manages split button group navigation across child controls */
    <div
      ref={containerRef}
      role="group"
      aria-label={typeof mainLabel === "string" ? mainLabel : undefined}
      className={`relative inline-flex shrink-0 ${className}`}
      onKeyDown={handleKeyDown}
    >
      {/* Keep the button surface clipped by the shared border. The popup is a
          sibling so it can escape that clip without making the corner radius
          depend on the buttons' own backgrounds — and so the right-click and
          press-and-hold handlers below cover the button surface only, leaving
          an already-open menu to close normally rather than re-opening. */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- gesture augmentation of the native buttons inside; keyboard parity is the group's onKeyDown plus the platform context-menu key, which arrives as contextmenu */}
      <div
        ref={buttonGroupRef}
        className={`cy-button-group cy-no-select ${btnSizes.groupContainer}`}
        onContextMenu={handleContextMenu}
        onTouchStart={handleTouchStart}
        onTouchMove={longPressHandlers.onTouchMove}
        onTouchEnd={longPressHandlers.onTouchEnd}
        onTouchCancel={longPressHandlers.onTouchCancel}
      >
        {/* Main Button */}
        <button
          ref={mainRef}
          type="button"
          onClick={handleMainClick}
          disabled={mainButtonDisabled}
          aria-disabled={mainActionDisabled || undefined}
          aria-label={mainAriaLabel}
          title={hideMenuButton ? collapsedTitle : mainTitle}
          aria-haspopup={hideMenuButton ? "listbox" : undefined}
          aria-expanded={hideMenuButton ? isOpen : undefined}
          className={`${baseButtonClass} ${variantClass} ${btnSizes.splitButtonMain} font-medium rounded-none gap-1 ${mainClassName} ${
            hideMenuButton ? "relative" : ""
          } ${mainActionDisabled ? disabledClass : ""}`}
        >
          {mainLabel}
          {hideMenuButton && badgeElement}
          {/* Flyout marker: the standard toolbar hint that a hidden menu is
              attached. Absolutely positioned so it costs no layout width —
              which is the entire point of collapsing the chevron away. */}
          {hideMenuButton && (
            <span
              aria-hidden="true"
              data-testid="split-button-flyout-marker"
              className="pointer-events-none absolute bottom-[2px] right-[2px] h-0 w-0 border-b-4 border-l-4 border-b-current border-l-transparent opacity-70"
            />
          )}
        </button>

        {!hideMenuButton && (
          <>
            {/* Separator — mirrors VS Code's monaco-button-dropdown-separator:
                outer div fills with button background (padding creates the inset),
                inner 1px div is the visible hairline using --vscode-button-separator */}
            <div
              className={`${separatorClass} ${btnSizes.separatorPy} shrink-0`}
            >
              <div className="w-px h-full bg-current opacity-40" />
            </div>

            {/* Dropdown Trigger */}
            <button
              ref={triggerRef}
              type="button"
              onClick={toggleDropdown}
              disabled={menuDisabled}
              title={dropdownTitle}
              aria-label={dropdownAriaLabel}
              aria-haspopup="listbox"
              aria-expanded={isOpen}
              className={`${baseButtonClass} ${variantClass} ${btnSizes.splitButtonDropdown} rounded-none ${
                menuDisabled ? disabledClass : ""
              } ${isOpen ? "bg-btn-secondary-hover" : ""} ${dropdownClassName}`}
            >
              {badgeElement}
              {dropdownIcon || defaultChevron}
            </button>
          </>
        )}
      </div>

      <DropdownPortal
        ref={dropdownRef}
        isOpen={isOpen}
        popupPos={popupPos}
        role="listbox"
        // Keeps navigation working while the menu is portaled away from the
        // split-button group.
        onKeyDown={handleMenuKeyDown}
        className="min-w-[200px] rounded-sm shadow-lg overflow-hidden"
      >
        {menuItems}
      </DropdownPortal>
    </div>
  );
};
