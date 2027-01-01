import { useEffect, useState, type RefObject } from "react";
import {
  TEXT_SELECTION_LOCK_ATTRIBUTE,
  TEXT_SELECTION_SCOPE_ATTRIBUTE,
} from "@root/types/DashboardConstants";
import { isEditableClipboardTarget } from "@utils/clipboard";
import { clamp } from "@utils/number";
import {
  OUTPUT_ROW_CONTAINER_SELECTOR,
  OUTPUT_STICKY_COPY_SELECTOR,
  OUTPUT_STICKY_SLOT_SELECTOR,
} from "@utils/outputDom";

/** The rows at the two ends of a text selection, in the order it was made. */
export interface SelectedRowEnds {
  anchorKey: string;
  focusKey: string;
}

/** Row holding a selection boundary point, when it is in a row of `pane`. */
function findBoundaryRowKey(
  pane: Element,
  node: Node | null,
  offset: number
): string | undefined {
  if (!node || !pane.contains(node)) return undefined;
  const element = node instanceof Element ? node : node.parentElement;
  const row = element?.closest("[data-row-key]");
  if (row) return row.getAttribute("data-row-key") ?? undefined;
  // Between two rows, the boundary is an offset into the row container.
  const child = node.childNodes[offset] ?? node.childNodes[offset - 1];
  return child instanceof Element
    ? (child.getAttribute("data-row-key") ?? undefined)
    : undefined;
}

/**
 * The part of the pane a selection starting at `node` is confined to. Rows and
 * the pinned step header are separate: the header comes first in the document,
 * so a selection reaching it from a row would take in every row above.
 */
function findSelectionScope(pane: Element, node: Node): Element {
  const element = node instanceof Element ? node : node.parentElement;
  const scope = element?.closest(
    `${OUTPUT_ROW_CONTAINER_SELECTOR}, ${OUTPUT_STICKY_COPY_SELECTOR}`
  );
  return scope && pane.contains(scope) ? scope : pane;
}

/** How far inside the pane's edges a drag outside it is read, in pixels. */
const EDGE_INSET_PX = 4;

/** The text position at a viewport point. */
function caretFromPoint(
  x: number,
  y: number
): { node: Node; offset: number } | null {
  if (typeof document.caretPositionFromPoint === "function") {
    const caret = document.caretPositionFromPoint(x, y);
    return caret && { node: caret.offsetNode, offset: caret.offset };
  }
  // Safari before 18.4.
  const range = document.caretRangeFromPoint?.(x, y);
  return range
    ? { node: range.startContainer, offset: range.startOffset }
    : null;
}

/** The point of the pane's readable area nearest to a viewport point. */
function clampToReadableArea(
  pane: Element,
  x: number,
  y: number
): { x: number; y: number } {
  const rect = pane.getBoundingClientRect();
  const slot = pane.querySelector(OUTPUT_STICKY_SLOT_SELECTOR);
  const stickyCopy = pane.querySelector(OUTPUT_STICKY_COPY_SELECTOR);
  const top =
    stickyCopy?.getBoundingClientRect().bottom ??
    slot?.getBoundingClientRect().top ??
    rect.top;
  return {
    x: clamp(x, rect.left + EDGE_INSET_PX, rect.right - EDGE_INSET_PX),
    y: clamp(y, top + EDGE_INSET_PX, rect.bottom - EDGE_INSET_PX),
  };
}

/**
 * Makes drag-selecting text in the output pane behave as if the pane were a
 * plain document:
 *
 * - While a selection starts in the pane, nothing outside it is selectable, so
 *   a drag past the pane's edge does not take in neighboring panels. The lock
 *   is lifted by the next press or focus outside, so those panels' own text
 *   stays selectable. It follows the selection, not the pointer: the webview
 *   is an iframe that can miss a drag's release, and iOS selection handles
 *   send no pointer events at all.
 * - While the pointer is outside, it extends the selection to the nearest
 *   visible text. Browsers keep auto-scrolling the pane but stop extending a
 *   selection over text that is not selectable.
 * - It returns the rows at the ends of the selection, which
 *   `useOutputVirtualization` keeps mounted. Unmounting a row holding either
 *   end makes the browser drop or move the selection.
 */
export function useOutputTextSelection(
  outputRef: RefObject<HTMLDivElement | null>
): SelectedRowEnds | null {
  const [selectedRows, setSelectedRows] = useState<SelectedRowEnds | null>(
    null
  );

  useEffect(() => {
    let scope: Element | null = null;
    const lockTo = (next: Element | null) => {
      if (next === scope) return;
      scope?.removeAttribute(TEXT_SELECTION_SCOPE_ATTRIBUTE);
      next?.setAttribute(TEXT_SELECTION_SCOPE_ATTRIBUTE, "");
      document.documentElement.toggleAttribute(
        TEXT_SELECTION_LOCK_ATTRIBUTE,
        next !== null
      );
      scope = next;
    };

    // Where a mouse drag that began in the pane is now.
    let dragPoint: { x: number; y: number } | null = null;
    let extendFrame: number | null = null;
    const extendToDragPoint = () => {
      const pane = outputRef.current;
      if (!pane || !scope || !dragPoint) return;
      const { x, y } = dragPoint;
      if (scope.contains(document.elementFromPoint(x, y))) return;
      const inside = clampToReadableArea(pane, x, y);
      const caret = caretFromPoint(inside.x, inside.y);
      // A row scrolled into view this frame may not be rendered yet.
      if (
        caret &&
        scope.contains(caret.node) &&
        findBoundaryRowKey(pane, caret.node, caret.offset) !== undefined
      ) {
        window.getSelection()?.extend(caret.node, caret.offset);
      }
    };
    const scheduleExtend = () => {
      if (!dragPoint) return;
      extendFrame ??= requestAnimationFrame(() => {
        extendFrame = null;
        extendToDragPoint();
      });
    };
    const handlePointerMove = (event: PointerEvent) => {
      if (!dragPoint) return;
      // The release can happen outside the iframe, unseen.
      if ((event.buttons & 1) === 0) {
        dragPoint = null;
        return;
      }
      dragPoint = { x: event.clientX, y: event.clientY };
      scheduleExtend();
    };
    const handlePointerEnd = (event: PointerEvent) => {
      if (event.type === "pointerup") extendToDragPoint();
      dragPoint = null;
    };
    const handleScroll = (event: Event) => {
      if (event.target === outputRef.current) scheduleExtend();
    };

    const handleSelectionChange = () => {
      const pane = outputRef.current;
      const selection = window.getSelection();
      const anchorNode = selection?.anchorNode;
      if (
        !pane ||
        !selection ||
        !anchorNode ||
        selection.isCollapsed ||
        !pane.contains(anchorNode)
      ) {
        lockTo(null);
        setSelectedRows(null);
        return;
      }

      // Focusing a text field can leave the pane's selection in place, and
      // iOS Safari refuses typing in a field that is not selectable.
      const focused = document.activeElement;
      const isTypingElsewhere =
        isEditableClipboardTarget(focused) && !pane.contains(focused);
      lockTo(isTypingElsewhere ? null : findSelectionScope(pane, anchorNode));

      const anchorKey = findBoundaryRowKey(
        pane,
        anchorNode,
        selection.anchorOffset
      );
      const focusKey = findBoundaryRowKey(
        pane,
        selection.focusNode,
        selection.focusOffset
      );
      const start = anchorKey ?? focusKey;
      const end = focusKey ?? anchorKey;
      setSelectedRows((previous) => {
        if (start === undefined || end === undefined) return null;
        return previous?.anchorKey === start && previous.focusKey === end
          ? previous
          : { anchorKey: start, focusKey: end };
      });
    };

    const isInPane = (target: EventTarget | null) =>
      target instanceof Node && !!outputRef.current?.contains(target);
    const handlePointerDown = (event: PointerEvent) => {
      dragPoint = null;
      if (!isInPane(event.target)) {
        lockTo(null);
      } else if (event.pointerType === "mouse" && event.button === 0) {
        dragPoint = { x: event.clientX, y: event.clientY };
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInPane(event.target)) lockTo(null);
    };

    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("focusin", handleFocusIn, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointermove", handlePointerMove, true);
    document.addEventListener("pointerup", handlePointerEnd, true);
    document.addEventListener("pointercancel", handlePointerEnd, true);
    document.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("focusin", handleFocusIn, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointermove", handlePointerMove, true);
      document.removeEventListener("pointerup", handlePointerEnd, true);
      document.removeEventListener("pointercancel", handlePointerEnd, true);
      document.removeEventListener("scroll", handleScroll, true);
      if (extendFrame !== null) cancelAnimationFrame(extendFrame);
      lockTo(null);
    };
  }, [outputRef]);

  return selectedRows;
}
