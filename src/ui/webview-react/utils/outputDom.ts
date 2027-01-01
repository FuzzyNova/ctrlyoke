import {
  OUTPUT_FIND_ACTIVE_ATTRIBUTE,
  OUTPUT_FIND_ACTIVE_CLASS,
} from "./outputFind";
import {
  OUTPUT_SCROLL_ALIGNMENTS,
  OUTPUT_SCROLL_ANCHOR_MODES,
  type OutputScrollAlignment,
  type OutputScrollAnchorMode,
} from "@root/types/DashboardConstants";
import { WebviewLog } from "./logger";

/** The element holding every output row (virtualized or not). */
export const OUTPUT_ROW_CONTAINER_SELECTOR = "[data-output-row-container]";
/**
 * Zero-height slot at the top of the readable area, below a pinned run banner.
 * It holds the pinned header copy while there is one.
 */
export const OUTPUT_STICKY_SLOT_SELECTOR = "[data-output-sticky-slot]";
/** The pinned copy of the header of the step being read. */
export const OUTPUT_STICKY_COPY_SELECTOR = "[data-output-sticky-copy]";
/** The box the autoscroll glide clips while it translates the row container. */
export const OUTPUT_GLIDE_CLIP_SELECTOR = "[data-output-glide-clip]";
/**
 * Names the row a pinned sticky-header copy shows. It is not `data-row-key`,
 * which scroll anchoring and measurement treat as a row in the stream.
 */
export const OUTPUT_STICKY_ROW_KEY_ATTRIBUTE = "data-sticky-row-key";

/** Key of the output row (stream or sticky copy) that contains `element`. */
export function findOutputRowKey(element: Element | null): string | undefined {
  const rowElement = element?.closest(
    `[data-row-key], [${OUTPUT_STICKY_ROW_KEY_ATTRIBUTE}]`
  );
  return (
    rowElement?.getAttribute("data-row-key") ??
    rowElement?.getAttribute(OUTPUT_STICKY_ROW_KEY_ATTRIBUTE) ??
    undefined
  );
}

export interface ViewportRowAnchor {
  rowKey: string;
  offsetTop: number;
  rowOffsetPx: number;
  viewportOffsetTop: number;
}

export function getMeasuredElementHeight(element: HTMLElement): number {
  return Math.max(
    element.getBoundingClientRect().height,
    element.offsetHeight,
    element.scrollHeight
  );
}

export function getResizeObserverEntryHeight(
  entry: ResizeObserverEntry | undefined
): number | null {
  const borderBox = entry?.borderBoxSize?.[0];
  if (borderBox) {
    return borderBox.blockSize;
  }

  const contentBox = entry?.contentBoxSize?.[0];
  if (contentBox) {
    return contentBox.blockSize;
  }

  return entry?.contentRect.height ?? null;
}

export function findRenderedRowElement(
  scrollElement: HTMLDivElement,
  rowIndex: number
): HTMLDivElement | null {
  return scrollElement.querySelector<HTMLDivElement>(
    `[data-index="${rowIndex}"]`
  );
}

export function findRenderedRowElementByKey(
  scrollElement: HTMLDivElement,
  rowKey: string
): HTMLDivElement | null {
  return (
    Array.from(
      scrollElement.querySelectorAll<HTMLDivElement>("[data-row-key]")
    ).find((element) => element.dataset.rowKey === rowKey) ?? null
  );
}

export function captureViewportRowAnchor(
  scrollElement: HTMLDivElement,
  mode: OutputScrollAnchorMode = OUTPUT_SCROLL_ANCHOR_MODES.VISIBLE_TOP
): ViewportRowAnchor | null {
  const containerRect = scrollElement.getBoundingClientRect();
  const viewportCenter = containerRect.top + containerRect.height / 2;
  let best: { element: HTMLDivElement; distance: number } | null = null;
  let bestVisibleTop: { element: HTMLDivElement; distance: number } | null =
    null;

  for (const element of scrollElement.querySelectorAll<HTMLDivElement>(
    "[data-row-key]"
  )) {
    const rowKey = element.dataset.rowKey;
    if (!rowKey) continue;

    const rowRect = element.getBoundingClientRect();
    if (
      rowRect.bottom <= containerRect.top ||
      rowRect.top >= containerRect.bottom
    ) {
      continue;
    }

    const rowCenter = rowRect.top + rowRect.height / 2;
    const distance = Math.abs(rowCenter - viewportCenter);
    if (rowRect.top >= containerRect.top) {
      // Nearest the container's TOP, which is what "visible-top" claims. This
      // scored against the viewport *centre* until 2026-08-13, so the committed
      // anchor was routinely a few hundred pixels down the pane (offsets of
      // 244-325 in a 586px viewport are all over that day's profiler log). Two
      // things went wrong downstream. Every row resizing in the band above the
      // anchor displaced it while failing the "above the viewport" test that
      // decides whether the lock's correction lands in the same paint as the
      // reflow — see shouldSyncMeasurementCorrection. And a tall row, whose top
      // can sit far above the fold while its centre is near it, produced wildly
      // negative offsets (-2261, -731) that are self-consistent but useless as a
      // restore reference.
      const topDistance = rowRect.top - containerRect.top;
      if (!bestVisibleTop || topDistance < bestVisibleTop.distance) {
        bestVisibleTop = { element, distance: topDistance };
      }
    }
    if (!best || distance < best.distance) {
      best = { element, distance };
    }
  }

  const anchorElement =
    mode === OUTPUT_SCROLL_ANCHOR_MODES.CENTER_POINT
      ? (best?.element ?? bestVisibleTop?.element ?? null)
      : (bestVisibleTop?.element ?? best?.element ?? null);
  if (!anchorElement) {
    return null;
  }

  const anchorRect = anchorElement.getBoundingClientRect();
  const anchorPoint =
    mode === OUTPUT_SCROLL_ANCHOR_MODES.CENTER_POINT
      ? Math.min(Math.max(viewportCenter, anchorRect.top), anchorRect.bottom)
      : anchorRect.top;
  const offsetTop = anchorRect.top - containerRect.top;

  // TEMP DEBUG (scroll-to-top investigation — remove after diagnosis, grep
  // "[scroll-debug]"). Always-on trace, not gated by the performance
  // profiler, so it shows up in a production install's trace log (see
  // dev/reference/DEVELOPING_CTRLYOKE_WITH_CTRLYOKE.md for enabling that).
  // When no rendered row's top sits inside the viewport — routine once a
  // scroll-seek placeholder or a real diff/tool-call block is taller than the
  // pane — this falls back to the nearest-by-center row, whose top can sit
  // far outside [0, viewport height] (see the comment above on bestVisibleTop).
  // That becomes a ROW target's viewportOffsetPx, and
  // resolveScrollTopForTarget's restore math clamps to >= 0 — a candidate
  // mechanism for the pane snapping to the very top.
  if (mode === OUTPUT_SCROLL_ANCHOR_MODES.VISIBLE_TOP && !bestVisibleTop) {
    WebviewLog.trace(
      "[scroll-debug] captureViewportRowAnchor: no row top in viewport, using center-distance fallback",
      {
        rowKey: anchorElement.dataset.rowKey ?? null,
        offsetTop,
        viewportHeight: containerRect.height,
      }
    );
  }

  return {
    rowKey: anchorElement.dataset.rowKey ?? "",
    offsetTop,
    rowOffsetPx: anchorPoint - anchorRect.top,
    viewportOffsetTop: anchorPoint - containerRect.top,
  };
}

export function alignRowElementToViewport(
  scrollElement: HTMLDivElement,
  rowElement: HTMLElement,
  align: OutputScrollAlignment,
  topInsetPx = 0
): boolean {
  const containerRect = scrollElement.getBoundingClientRect();
  const rowRect = rowElement.getBoundingClientRect();
  const delta =
    align === OUTPUT_SCROLL_ALIGNMENTS.END
      ? rowRect.bottom - containerRect.bottom
      : align === OUTPUT_SCROLL_ALIGNMENTS.CENTER
        ? rowRect.top +
          rowRect.height / 2 -
          (containerRect.top + containerRect.height / 2)
        : rowRect.top - containerRect.top - topInsetPx;

  if (Math.abs(delta) < 2) {
    return true;
  }

  const maxScroll = Math.max(
    0,
    scrollElement.scrollHeight - scrollElement.clientHeight
  );
  scrollElement.scrollTop = Math.max(
    0,
    Math.min(maxScroll, scrollElement.scrollTop + delta)
  );
  return false;
}

export function getRowScopedScrollTop(
  scrollElement: HTMLDivElement,
  rowElement: HTMLElement,
  align: OutputScrollAlignment,
  topInsetPx = 0
): number {
  const containerRect = scrollElement.getBoundingClientRect();
  const rowRect = rowElement.getBoundingClientRect();
  const delta =
    align === OUTPUT_SCROLL_ALIGNMENTS.END
      ? rowRect.bottom - containerRect.bottom
      : align === OUTPUT_SCROLL_ALIGNMENTS.CENTER
        ? rowRect.top +
          rowRect.height / 2 -
          (containerRect.top + containerRect.height / 2)
        : rowRect.top - containerRect.top - topInsetPx;
  const maxScroll = Math.max(
    0,
    scrollElement.scrollHeight - scrollElement.clientHeight
  );
  return Math.max(0, Math.min(maxScroll, scrollElement.scrollTop + delta));
}

export function getEstimatedRowScopedScrollTop(
  scrollElement: HTMLDivElement,
  rowStart: number,
  rowSize: number | undefined,
  align: OutputScrollAlignment,
  topInsetPx = 0
): number {
  const target =
    align === OUTPUT_SCROLL_ALIGNMENTS.END
      ? rowStart + (rowSize ?? 0) - scrollElement.clientHeight
      : align === OUTPUT_SCROLL_ALIGNMENTS.CENTER
        ? rowStart + (rowSize ?? 0) / 2 - scrollElement.clientHeight / 2
        : rowStart - topInsetPx;
  const maxScroll = Math.max(
    0,
    scrollElement.scrollHeight - scrollElement.clientHeight
  );
  return Math.max(0, Math.min(maxScroll, target));
}

export interface ActiveFindRevealResult {
  adjusted: boolean;
  foundMark: boolean;
  foundRow: boolean;
  rowKey: string | null;
  rowViewportOffsetPx: number | null;
}

export function revealActiveFindMatchInRow(
  scrollElement: HTMLDivElement,
  rowIndex: number
): ActiveFindRevealResult {
  const rowElement = findRenderedRowElement(scrollElement, rowIndex);
  if (!rowElement) {
    return {
      adjusted: false,
      foundMark: false,
      foundRow: false,
      rowKey: null,
      rowViewportOffsetPx: null,
    };
  }

  // Most renderers emit a semantic <mark data-find-active>. react-diff-view's
  // custom renderToken callback only runs for top-level tokens, however, so an
  // active match nested inside a syntax-highlight token is rendered by its
  // default recursive renderer as a span with the active class. Support both
  // representations of the same active-match contract.
  const activeMark = rowElement.querySelector<HTMLElement>(
    `[${OUTPUT_FIND_ACTIVE_ATTRIBUTE}="true"], .${OUTPUT_FIND_ACTIVE_CLASS}`
  );
  if (!activeMark) {
    return {
      adjusted: false,
      foundMark: false,
      foundRow: true,
      rowKey: rowElement.dataset.rowKey ?? null,
      rowViewportOffsetPx: null,
    };
  }

  const containerRect = scrollElement.getBoundingClientRect();
  const rowRect = rowElement.getBoundingClientRect();
  const markRect = activeMark.getBoundingClientRect();
  const rowViewportOffsetBeforeScroll = rowRect.top - containerRect.top;
  const scrollTopBeforeReveal = scrollElement.scrollTop;
  const markFullyVisible =
    markRect.top >= containerRect.top &&
    markRect.bottom <= containerRect.bottom;

  if (!markFullyVisible) {
    const delta =
      markRect.top +
      markRect.height / 2 -
      (containerRect.top + containerRect.height / 2);
    const maxScroll = Math.max(
      0,
      scrollElement.scrollHeight - scrollElement.clientHeight
    );
    scrollElement.scrollTop = Math.max(
      0,
      Math.min(maxScroll, scrollElement.scrollTop + delta)
    );
  }

  // The persistent scroll target must describe where the row sits *after* the
  // match reveal. getBoundingClientRect() above was captured before the
  // scrollTop write, so keeping that stale offset lets the anchor lock undo the
  // match-specific scroll on its next layout pass. Derive the landed offset
  // from the actual (possibly clamped) scroll delta instead.
  const appliedScrollDelta = scrollElement.scrollTop - scrollTopBeforeReveal;

  return {
    adjusted: !markFullyVisible,
    foundMark: true,
    foundRow: true,
    rowKey: rowElement.dataset.rowKey ?? null,
    rowViewportOffsetPx: rowViewportOffsetBeforeScroll - appliedScrollDelta,
  };
}
