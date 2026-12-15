/**
 * Shared utilities for all portal dropdown components.
 */

const DROPDOWN_VIEWPORT_PADDING = 4;

/** The fixed popup coordinates computed by useDropdownPortalPosition. */
export interface PopupPosition {
  top?: number;
  bottom?: number;
  left: number;
  /** Standard width — matches the trigger button. Omit for min-width-based sizing. */
  width?: number;
  /** Minimum width — used by compact action menus wider than their trigger. */
  minWidth?: number;
  /** Maximum width — used to keep the popup inside the viewport. */
  maxWidth?: number;
  maxHeight: number;
}

/** Convert a CSS max-height prop string ("60vh", "150px") to pixels. */
export function parsePropMaxHeight(h: string): number {
  if (h.endsWith("vh")) return (parseFloat(h) / 100) * window.innerHeight;
  return parseFloat(h);
}

/**
 * Parse a pixel-sized CSS prop (e.g. "240px") to a numeric value.
 *
 * Returns undefined for unsupported units so callers can fall back safely.
 */
export function parsePixelProp(value?: string): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?px$/.test(trimmed) || /^\d+(\.\d+)?$/.test(trimmed)) {
    return Number.parseFloat(trimmed);
  }
  return undefined;
}

export interface HorizontalPopupConstraint {
  left: number;
  width?: number;
  minWidth?: number;
  maxWidth: number;
}

/**
 * Clamp a popup's horizontal placement so it remains fully visible.
 */
export function constrainPopupToViewport({
  left,
  width,
  minWidth,
  maxWidth,
  preferredWidth,
  viewportWidth = window.innerWidth,
  padding = DROPDOWN_VIEWPORT_PADDING,
}: {
  left: number;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  preferredWidth?: number;
  viewportWidth?: number;
  padding?: number;
}): HorizontalPopupConstraint {
  const availableWidth = Math.max(0, viewportWidth - padding * 2);
  const effectiveMaxWidth = Math.min(
    maxWidth ?? Number.POSITIVE_INFINITY,
    availableWidth
  );
  const effectiveWidth =
    width !== undefined ? Math.min(width, effectiveMaxWidth) : undefined;
  const effectiveMinWidth =
    minWidth !== undefined ? Math.min(minWidth, effectiveMaxWidth) : undefined;
  const clampWidth = Math.min(
    Math.max(effectiveWidth ?? 0, preferredWidth ?? effectiveMinWidth ?? 0),
    effectiveMaxWidth
  );
  const clampedLeft = Math.max(
    padding,
    Math.min(left, viewportWidth - clampWidth - padding)
  );
  // `left` is clamped for `clampWidth`, but content-sized popups (long option
  // descriptions) can grow past it. Cap the max width to the space right of
  // `left` so such a popup truncates its rows instead of running off-screen.
  const roomToRight = Math.max(0, viewportWidth - clampedLeft - padding);
  const cap = (value: number | undefined) =>
    value === undefined ? undefined : Math.min(value, roomToRight);

  return {
    left: clampedLeft,
    width: cap(effectiveWidth),
    minWidth: cap(effectiveMinWidth),
    maxWidth: Math.min(effectiveMaxWidth, roomToRight),
  };
}

/**
 * Widen a trigger-anchored popup to at least `minWidth`, for triggers
 * narrower than their popup's content (a short button label, a filter pill),
 * keeping it inside the viewport. Without `minWidth` the popup keeps the
 * trigger's width.
 */
export function withPopupMinWidth(
  pos: PopupPosition | null,
  minWidth: number | undefined
): PopupPosition | null {
  if (!pos || !minWidth) return pos;
  const constrained = constrainPopupToViewport({
    left: pos.left,
    width: pos.width,
    minWidth: Math.max(pos.width ?? 0, minWidth),
    preferredWidth: minWidth,
  });
  return {
    top: pos.top,
    bottom: pos.bottom,
    left: constrained.left,
    width: constrained.width,
    minWidth: constrained.minWidth,
    maxWidth: constrained.maxWidth,
    maxHeight: pos.maxHeight,
  };
}

/** The state of one option row in a select's open list. */
export interface DropdownOptionRowState {
  /** The row is the current value (or a checked item of a multi-select). */
  selected?: boolean;
  /** The row cannot be chosen. */
  disabled?: boolean;
  /** The row has the keyboard highlight (usePickerListbox's activeValue). */
  active?: boolean;
  /** The row is in the "Show hidden" section of a hideable select. */
  hidden?: boolean;
}

/**
 * Padding and type of an option row's label: on the row itself, or on the
 * row's primary button when the row also holds secondary buttons.
 */
export const DROPDOWN_OPTION_CONTENT_CLASS = "px-2 py-1.5 text-xs text-left";

/**
 * Chrome of one option row in CustomSelect, HarnessDropdown,
 * MultiCheckboxDropdown, SkillsSelect and PriorContextSelect: the single
 * source for its background, hover and cursor in each state.
 *
 * Every row carries `cy-dropdown-row` whatever its state, so the touch row
 * rule and the high-contrast outline in globals.css can key on that class
 * alone. A selected row adds `cy-dropdown-row-selected` (outline kept lit), a
 * disabled row `cy-dropdown-row-disabled` (no hover outline), and the
 * keyboard-highlighted row `cy-dropdown-row-active`.
 */
export function dropdownOptionRowClass({
  selected = false,
  disabled = false,
  active = false,
  hidden = false,
}: DropdownOptionRowState = {}): string {
  const classes = ["cy-dropdown-row"];
  if (selected) {
    classes.push(
      "bg-dropdown-selected-bg text-list-active-fg cy-dropdown-row-selected"
    );
  } else if (disabled) {
    classes.push("opacity-50 cursor-not-allowed cy-dropdown-row-disabled");
  } else if (hidden) {
    classes.push("opacity-60 italic hover:bg-list-hover-bg cursor-pointer");
  } else {
    classes.push(
      "hover:bg-list-hover-bg hover:text-list-highlight-fg cursor-pointer"
    );
  }
  if (active) classes.push("cy-dropdown-row-active");
  return classes.join(" ");
}

/** Heading above a group of options (CustomSelect groups, SkillsSelect). */
export const DROPDOWN_GROUP_HEADER_CLASS =
  "px-2 py-1 text-xxs text-description-fg uppercase font-semibold tracking-wide";

/** A run of consecutive options that share one `group` (or have none). */
export interface DropdownOptionSegment<T> {
  group?: string;
  items: { option: T; index: number }[];
}

/**
 * Split options into runs of consecutive options with the same `group`,
 * keeping each option's index in the flat list (for the keyboard highlight).
 */
export function groupDropdownOptions<T extends { group?: string }>(
  options: readonly T[]
): DropdownOptionSegment<T>[] {
  const segments: DropdownOptionSegment<T>[] = [];
  options.forEach((option, index) => {
    const last = segments[segments.length - 1];
    if (last && last.group === option.group) {
      last.items.push({ option, index });
    } else {
      segments.push({ group: option.group, items: [{ option, index }] });
    }
  });
  return segments;
}
