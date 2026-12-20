import { useVirtualizer } from "@tanstack/react-virtual";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { defaultRangeExtractor } from "@tanstack/react-virtual";

export interface VirtualizedListRange {
  /** The currently visible range, inclusive. */
  visibleStartIndex: number;
  visibleEndIndex: number;
  /** The visible range expanded by the virtualizer overscan, inclusive. */
  overscanStartIndex: number;
  overscanEndIndex: number;
  /** Aliases for consumers that only need the visible range. */
  startIndex: number;
  endIndex: number;
}

interface VirtualizedListFoundationOptions {
  count: number;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  estimateSize: (index: number) => number;
  getItemKey: (index: number) => React.Key;
  overscan: number;
  focusRetentionEnabled?: boolean;
  layoutResetKey?: string | number;
  /**
   * Identifies what the listing shows (path, query, sort, ref), not the
   * server snapshot serving it. When the scroll container last showed a
   * different key, the list scrolls back to the top. Leave it unchanged for
   * layout changes, refreshes and snapshot renewals so the position holds.
   */
  scrollResetKey?: string | number;
  rangeNotificationKey?: string | number;
  onRangeChange?: (range: VirtualizedListRange) => void;
}

/**
 * The scroll reset key each scroll container last displayed. Keyed by the
 * container rather than held in the hook, because consumers unmount the list
 * while a new listing loads, so the hook never sees the key change itself.
 */
const displayedScrollResetKeys = new WeakMap<HTMLElement, string | number>();

/**
 * Shared TanStack wiring for dense and sparse lists.
 *
 * The scroll element is deliberately resolved after the parent has attached
 * its ref. React runs a child's layout effects before the host ref callback,
 * so omitting this one-shot render leaves a parent-owned virtualizer blank.
 */
export function useVirtualizedListFoundation({
  count,
  scrollContainerRef,
  estimateSize,
  getItemKey,
  overscan,
  focusRetentionEnabled = true,
  layoutResetKey,
  scrollResetKey,
  rangeNotificationKey,
  onRangeChange,
}: VirtualizedListFoundationOptions) {
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const [scrollElementReady, markScrollElementResolvable] = useState(false);

  const rangeExtractor = React.useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indexes = defaultRangeExtractor(range);
      if (
        focusedIndex === null ||
        focusedIndex < 0 ||
        focusedIndex >= range.count ||
        indexes.includes(focusedIndex)
      ) {
        return indexes;
      }
      return [...indexes, focusedIndex].sort((left, right) => left - right);
    },
    [focusedIndex]
  );

  const rowVirtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize,
    overscan,
    rangeExtractor,
    getItemKey,
  });

  useLayoutEffect(() => {
    markScrollElementResolvable(true);
  }, []);

  useEffect(() => {
    // The state is intentionally part of this hook even though TanStack
    // obtains the element through getScrollElement. Its one-shot transition
    // schedules the render that makes the parent-owned ref resolvable.
    if (!scrollElementReady || !focusRetentionEnabled) {
      setFocusedIndex(null);
      return;
    }

    const container = scrollContainerRef.current;
    if (!container) return;

    const getFocusedRowIndex = (): number | null => {
      const activeElement = document.activeElement;
      if (
        !(activeElement instanceof Element) ||
        !container.contains(activeElement)
      ) {
        return null;
      }
      const row = activeElement.closest<HTMLElement>("[data-index]");
      const index = row?.dataset.index;
      return index === undefined ? null : Number(index);
    };

    const handleFocusIn = (event: FocusEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLElement>("[data-index]");
      const index = row?.dataset.index;
      setFocusedIndex(index === undefined ? null : Number(index));
    };
    const handleFocusOut = (): void => {
      queueMicrotask(() => setFocusedIndex(getFocusedRowIndex()));
    };

    container.addEventListener("focusin", handleFocusIn);
    container.addEventListener("focusout", handleFocusOut);
    return () => {
      container.removeEventListener("focusin", handleFocusIn);
      container.removeEventListener("focusout", handleFocusOut);
    };
  }, [focusRetentionEnabled, scrollContainerRef, scrollElementReady]);

  // A virtualizer mounting in an already-scrolled container keeps that
  // position (virtual-core 3.22.2+), so a new listing has to ask for the top.
  // Layout effects run before the consumers' passive scroll-to-index effects,
  // so an anchor restoration for the new listing still wins.
  useLayoutEffect(() => {
    if (scrollResetKey === undefined) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    if (displayedScrollResetKeys.get(container) === scrollResetKey) return;
    displayedScrollResetKeys.set(container, scrollResetKey);
    if (container.scrollTop === 0) return;
    rowVirtualizer.scrollToOffset(0);
    // The virtualizer may not have attached to a parent-owned container yet
    // (see scrollElementReady), and then scrollToOffset does nothing. Write the
    // element directly as well; the scroll event updates an attached one.
    container.scrollTop = 0;
    container.dispatchEvent(new Event("scroll"));
    // scrollElementReady reruns this once the parent's ref has attached.
  }, [rowVirtualizer, scrollContainerRef, scrollElementReady, scrollResetKey]);

  const previousLayoutResetKeyRef = useRef(layoutResetKey);
  useEffect(() => {
    if (previousLayoutResetKeyRef.current === layoutResetKey) return;
    previousLayoutResetKeyRef.current = layoutResetKey;
    rowVirtualizer.measure();
  }, [layoutResetKey, rowVirtualizer]);

  const lastRangeNotificationRef = useRef<string | null>(null);
  const rangeStartIndex = rowVirtualizer.range?.startIndex ?? null;
  const rangeEndIndex = rowVirtualizer.range?.endIndex ?? null;
  useEffect(() => {
    if (!onRangeChange || count <= 0) return;

    // Reading the virtual items also materializes the current TanStack range
    // during the first effect pass, before any scroll event has occurred.
    rowVirtualizer.getVirtualItems();
    const visibleRange = rowVirtualizer.range;
    if (!visibleRange) return;

    const nextRange: VirtualizedListRange = {
      visibleStartIndex: visibleRange.startIndex,
      visibleEndIndex: visibleRange.endIndex,
      overscanStartIndex: Math.max(
        0,
        visibleRange.startIndex - Math.max(0, overscan)
      ),
      overscanEndIndex: Math.min(
        count - 1,
        visibleRange.endIndex + Math.max(0, overscan)
      ),
      startIndex: visibleRange.startIndex,
      endIndex: visibleRange.endIndex,
    };
    const notificationSignature = [
      rangeNotificationKey ?? "",
      count,
      nextRange.visibleStartIndex,
      nextRange.visibleEndIndex,
      nextRange.overscanStartIndex,
      nextRange.overscanEndIndex,
    ].join(":");
    if (lastRangeNotificationRef.current === notificationSignature) return;

    lastRangeNotificationRef.current = notificationSignature;
    onRangeChange(nextRange);
  }, [
    count,
    onRangeChange,
    overscan,
    rangeNotificationKey,
    rangeEndIndex,
    rangeStartIndex,
    rowVirtualizer,
  ]);

  return { rowVirtualizer };
}
