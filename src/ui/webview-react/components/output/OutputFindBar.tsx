import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useElementNarrow } from "@hooks/useElementNarrow";
import type { OutputFindState } from "@hooks/useOutputFind";
import { ExitButton } from "@components/shared";
import { Icon } from "../shared/Icon";

const EXIT_DURATION_MS = 180;

/**
 * Where the Filter drawer sits relative to the bar: `beside` leaves the bar
 * left of a docked drawer, `over` lifts it above a full-width one.
 */
export const FIND_BAR_DRAWER_PLACEMENTS = {
  BESIDE: "beside",
  OVER: "over",
} as const;

export type FindBarDrawerPlacement =
  (typeof FIND_BAR_DRAWER_PLACEMENTS)[keyof typeof FIND_BAR_DRAWER_PLACEMENTS];

interface OutputFindBarProps {
  state: OutputFindState;
  drawerPlacement?: FindBarDrawerPlacement;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  onQueryChange: (query: string) => void;
  onNavigate: (direction: 1 | -1) => void;
  onToggleCaseSensitive: () => void;
  onClose: () => void;
  onKeyDown: (event: ReactKeyboardEvent) => void;
}

export function OutputFindBar({
  state,
  drawerPlacement,
  hasActiveFilters,
  onClearFilters,
  onQueryChange,
  onNavigate,
  onToggleCaseSensitive,
  onClose,
  onKeyDown,
}: OutputFindBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerDivRef = useRef<HTMLDivElement>(null);
  const [parentRef, isNarrow] = useElementNarrow<HTMLElement>(440);
  const [rendering, setRendering] = useState(state.isOpen);
  const [closing, setClosing] = useState(false);

  // Observe the *parent* element, not the bar itself. The bar's width changes
  // when isNarrow flips (left-2 added/removed), which would create a
  // ResizeObserver feedback loop if we watched the bar directly.
  useEffect(() => {
    if (!rendering) return;
    const parent = containerDivRef.current?.parentElement ?? null;
    parentRef(parent);
    return () => {
      parentRef(null);
    };
  }, [parentRef, rendering]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (state.isOpen) {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      setRendering(true);
      setClosing(false);
      inputRef.current?.focus();
      inputRef.current?.select();
      return;
    }

    if (!rendering) {
      return;
    }

    setClosing(true);
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
    }
    exitTimerRef.current = setTimeout(() => {
      setRendering(false);
      setClosing(false);
      exitTimerRef.current = null;
    }, EXIT_DURATION_MS);
  }, [rendering, state.isOpen]);

  if (!rendering) {
    return null;
  }

  const approxSuffix = state.truncated ? "+" : "";
  const counterLabel = state.approximate
    ? state.matchCount > 0
      ? isNarrow
        ? `${state.approximatePosition}/≈${state.approximateTotal}${approxSuffix}`
        : `${state.approximatePosition} of ≈${state.approximateTotal}${approxSuffix}`
      : "0"
    : state.matchCount > 0
      ? isNarrow
        ? `${state.currentMatch}/${state.matchCount}`
        : `${state.currentMatch} of ${state.matchCount}`
      : "0";

  return (
    // right offset clears the minimap rail (its width + an 8px gap) so the
    // bar never overlaps the minimap on wide screens.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- onKeyDown delegates events bubbling from interactive children (input, buttons)
    <div
      ref={containerDivRef}
      role="search"
      className={`cy-find-widget absolute top-0 ${
        // 17.5rem is the Filter drawer's `w-70`; `z-floating` clears its
        // `z-drawer` when the drawer takes the whole pane.
        drawerPlacement === FIND_BAR_DRAWER_PLACEMENTS.BESIDE
          ? "right-[calc(var(--cy-output-minimap-width)+17.5rem+0.5rem)] z-content-floating"
          : drawerPlacement === FIND_BAR_DRAWER_PLACEMENTS.OVER
            ? "right-[calc(var(--cy-output-minimap-width)+0.5rem)] z-floating"
            : "right-[calc(var(--cy-output-minimap-width)+0.5rem)] z-content-floating"
      } ${isNarrow ? "left-2" : ""} ${closing ? "animate-output-find-exit" : "animate-output-find-enter"}`}
      onKeyDown={onKeyDown}
      aria-hidden={closing}
    >
      <input
        ref={inputRef}
        type="text"
        value={state.query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder="Find in output"
        aria-label="Find in output"
        className="cy-find-widget-input"
      />
      <span className={`cy-find-widget-count ${isNarrow ? "w-12" : "w-24"}`}>
        {counterLabel}
      </span>
      <button
        type="button"
        className="icon-btn cy-find-widget-button"
        onClick={() => onNavigate(-1)}
        title="Previous match"
        aria-label="Previous match"
      >
        <Icon name="arrow-up" />
      </button>
      <button
        type="button"
        className="icon-btn cy-find-widget-button"
        onClick={() => onNavigate(1)}
        title="Next match"
        aria-label="Next match"
      >
        <Icon name="arrow-down" />
      </button>
      <button
        type="button"
        className="icon-btn cy-find-widget-button cy-find-widget-toggle"
        onClick={onToggleCaseSensitive}
        title="Match case"
        aria-label="Match case"
        aria-pressed={state.caseSensitive}
      >
        <Icon name="case-sensitive" />
      </button>
      {/* Always rendered, so a screen reader announces the hint appearing. */}
      <span
        className="text-xs text-description-fg empty:hidden"
        aria-live="polite"
      >
        {hasActiveFilters && state.query && state.matchCount === 0 && (
          <>
            Filtered: matches may be hidden{" "}
            <button
              type="button"
              className="text-link-fg underline"
              onClick={onClearFilters}
            >
              Clear filters
            </button>
          </>
        )}
      </span>
      <ExitButton
        className="shrink-0"
        onClick={onClose}
        title="Close find"
        aria-label="Close find"
      />
    </div>
  );
}
