import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDropdownPortalPosition } from "@hooks/useDropdownPortalPosition";
import { useClickOutside } from "@hooks/useClickOutside";
import {
  DATE_PRESET_OPTIONS,
  DATE_RANGE_PRESETS,
  applyDateRangeBound,
  applyDateRangePreset,
  formatDateRangeLabel,
  isDateRangeFilterActive,
  type DateRangeFilter,
} from "@utils/dateRangeFilter";
import {
  DROPDOWN_OPTION_CONTENT_CLASS,
  dropdownOptionRowClass,
  withPopupMinWidth,
} from "@utils/dropdownUtils";
import {
  formatMultiFilterLabel,
  isMultiFilterActive,
} from "@utils/filterLabels";
import { DropdownPortal } from "./DropdownPortal";
import { MultiCheckboxDropdown } from "./MultiCheckboxDropdown";
import { Icon } from "./Icon";

/**
 * Filter pills: every filter of a list as one row of rounded buttons that
 * scrolls sideways when it is wider than its container, so the filters cost a
 * single row however narrow the screen. A pill whose filter narrows the
 * results is highlighted. Used by Search History and the workflow lists.
 * The look lives in `.cy-filter-pill` (`styles/globals.css`).
 */

/** Classes for a pill trigger; `active` highlights a filter that narrows. */
export function filterPillClass(active: boolean): string {
  return `cy-filter-pill cy-dropdown-row${active ? " cy-filter-pill-active" : ""}`;
}

/** The sideways-scrolling row that holds a list's filter pills. */
export function FilterPillRow({
  id,
  ariaLabel,
  children,
}: {
  id?: string;
  ariaLabel: string;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      role="group"
      aria-label={ariaLabel}
      className="cy-no-select -mx-1 flex items-center gap-1.5 overflow-x-auto px-1 py-0.5 [scrollbar-width:thin]"
    >
      {children}
    </div>
  );
}

/**
 * A multi-select filter as a pill: its label names the selection ("All
 * Harnesses", "Claude Code", "3 Harnesses") and it is highlighted while
 * anything is left unselected.
 */
export function MultiSelectFilterPill<T extends string>({
  id,
  selectedValues,
  allValues,
  onChange,
  options,
  pluralLabel,
  dropdownMinWidth = 170,
}: {
  id: string;
  selectedValues: T[];
  allValues: readonly T[];
  onChange: (values: T[]) => void;
  options: Array<{ value: T; label: string; badgeClassName?: string }>;
  /** Capitalized plural, e.g. "Harnesses". */
  pluralLabel: string;
  dropdownMinWidth?: number;
}) {
  return (
    <MultiCheckboxDropdown
      id={id}
      selectedValues={selectedValues}
      onChange={(values) => onChange(values as T[])}
      options={options}
      placeholder={`No ${pluralLabel}`}
      buttonLabel={formatMultiFilterLabel(
        selectedValues,
        [...allValues],
        pluralLabel,
        options
      )}
      className="shrink-0"
      triggerClassName={filterPillClass(
        isMultiFilterActive(selectedValues, allValues)
      )}
      dropdownMaxHeight="260px"
      dropdownMinWidth={dropdownMinWidth}
    />
  );
}

/**
 * A pill that opens a small popup of its own controls (a text field, a list
 * of presets), for filters that are not a plain multi-select.
 */
export function PopoverFilterPill({
  id,
  label,
  ariaLabel,
  active,
  popupWidth,
  children,
}: {
  id: string;
  label: string;
  ariaLabel: string;
  active: boolean;
  popupWidth: number;
  children: (close: () => void) => ReactNode;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const popupPos = withPopupMinWidth(
    useDropdownPortalPosition(buttonRef, isOpen, "60vh"),
    popupWidth
  );
  const close = () => setIsOpen(false);
  useClickOutside([buttonRef, popupRef], isOpen, close);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== KEYBOARD_KEYS.ESCAPE) return;
      // Capture phase, so a surrounding drawer or menu that closes on Escape
      // never sees it while this popup is open.
      event.stopPropagation();
      setIsOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("keydown", handleEscape, true);
    return () => document.removeEventListener("keydown", handleEscape, true);
  }, [isOpen]);

  // Move focus into the popup once it has a position (it renders nothing
  // before), so typing or arrowing starts in the controls just opened.
  const positioned = popupPos !== null;
  useEffect(() => {
    if (!isOpen || !positioned) return;
    popupRef.current
      ?.querySelector<HTMLElement>("[data-autofocus], input, button")
      ?.focus();
  }, [isOpen, positioned]);

  return (
    <>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-controls={`${id}-popup`}
        aria-label={ariaLabel}
        className={filterPillClass(active)}
      >
        <span className="truncate">{label}</span>
        <Icon
          name={`chevron-${isOpen ? "up" : "down"}`}
          className="shrink-0 text-xxs"
        />
      </button>
      <DropdownPortal
        isOpen={isOpen}
        popupPos={popupPos}
        ref={popupRef}
        id={`${id}-popup`}
        role="dialog"
        ariaLabel={ariaLabel}
        className="cy-touch-text"
      >
        {children(close)}
      </DropdownPortal>
    </>
  );
}

/**
 * The date filter as a pill: its popup lists the presets, with two date
 * fields under them for a custom range, and its label names the range
 * ("Last 7 days", "From Dec 1").
 */
export function DateRangeFilterPill({
  id,
  value,
  onChange,
}: {
  id: string;
  value: DateRangeFilter;
  onChange: (value: DateRangeFilter) => void;
}) {
  return (
    <PopoverFilterPill
      id={id}
      label={formatDateRangeLabel(value)}
      ariaLabel="Workflow date range"
      active={isDateRangeFilterActive(value)}
      popupWidth={280}
    >
      {(close) => (
        <div className="flex flex-col">
          {DATE_PRESET_OPTIONS.map((option) => {
            const selected = value.preset === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={selected}
                data-autofocus={selected ? "true" : undefined}
                onClick={() => {
                  onChange(applyDateRangePreset(value, option.value));
                  if (option.value !== DATE_RANGE_PRESETS.CUSTOM) close();
                }}
                className={`w-full ${dropdownOptionRowClass({ selected })} ${DROPDOWN_OPTION_CONTENT_CLASS}`}
              >
                {option.label}
              </button>
            );
          })}
          {value.preset === DATE_RANGE_PRESETS.CUSTOM && (
            <div className="flex gap-2 border-t border-dropdown-border p-2">
              {(["from", "to"] as const).map((bound) => (
                <input
                  key={bound}
                  type="date"
                  aria-label={`Workflow date ${bound}`}
                  value={value[bound]}
                  onChange={(event) =>
                    onChange(
                      applyDateRangeBound(value, bound, event.target.value)
                    )
                  }
                  className="h-(--cy-input-height) min-w-0 flex-1 rounded-sm border border-input-border bg-input-bg px-1.5 text-xs text-input-fg outline-hidden focus:border-focus-border"
                />
              ))}
            </div>
          )}
        </div>
      )}
    </PopoverFilterPill>
  );
}

/** An on/off filter as a pill, such as "Only <workflow>" or Favorites. */
export function ToggleFilterPill({
  pressed,
  onToggle,
  ariaLabel,
  title,
  children,
}: {
  pressed: boolean;
  onToggle: () => void;
  ariaLabel: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onToggle}
      aria-label={ariaLabel}
      title={title}
      className={filterPillClass(pressed)}
    >
      {children}
    </button>
  );
}

/** The last pill of a row, shown only while a filter is on; resets them all. */
export function ClearFiltersPill({
  onClick,
  ariaLabel,
}: {
  onClick: () => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={ariaLabel}
      aria-label={ariaLabel}
      className={filterPillClass(false)}
    >
      <Icon name="clear-all" className="text-xxs" />
      <span>Clear</span>
    </button>
  );
}
