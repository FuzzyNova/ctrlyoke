/** Dragging a prompt editor's reference chip. */

import { UI_PLATFORMS } from "@root/types/DashboardConstants";
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { isCoarsePointer } from "@hooks/useMediaQuery";
import { writeFileRefDrag } from "@utils/fileDrag";
import { detectPlatform } from "@utils/platform";

/** The source of the chip drag that started in an editor. */
export interface DraggedChip {
  from: number;
  to: number;
  text: string;
}

export const setDraggedChip = StateEffect.define<DraggedChip | null>();

/** Follows the dragged range through edits made while the drag is running. */
export const draggedChipField = StateField.define<DraggedChip | null>({
  create: () => null,
  update(value, transaction) {
    let next = value;
    if (next && transaction.docChanged) {
      const from = transaction.changes.mapPos(next.from, 1);
      const to = Math.max(from, transaction.changes.mapPos(next.to, -1));
      next = { ...next, from, to };
    }
    for (const effect of transaction.effects) {
      if (effect.is(setDraggedChip)) next = effect.value;
    }
    return next;
  },
});

/** The chip being dragged out of this editor, if any. */
export function draggedChipOf(state: EditorState): DraggedChip | null {
  return state.field(draggedChipField, false) ?? null;
}

/** Whether dropping moves rather than copies, by CodeMirror's own modifiers. */
export function dragMoves(event: DragEvent): boolean {
  return detectPlatform() === UI_PLATFORMS.MAC ? !event.altKey : !event.ctrlKey;
}

/**
 * Makes a chip's element draggable, unless the pointer is coarse: a long press
 * opens the chip menu there. The view needs {@link draggedChipField}.
 */
export function makeChipDraggable(
  chip: HTMLElement,
  view: EditorView,
  findRange: () => { from: number; to: number } | null,
  isReadOnly: () => boolean
): void {
  if (isCoarsePointer()) return;
  chip.draggable = true;
  // On the chip itself, and stopped here: CodeMirror's `dragstart` would
  // replace the data with the selection.
  chip.addEventListener("dragstart", (event) => {
    event.stopPropagation();
    const range = findRange();
    const transfer = event.dataTransfer;
    if (!range || !transfer) return;
    const text = view.state.sliceDoc(range.from, range.to);
    writeFileRefDrag(transfer, [text]);
    if (!isReadOnly() && !view.state.readOnly) {
      transfer.effectAllowed = "copyMove";
    }
    transfer.setDragImage?.(chip, 0, 0);
    view.dispatch({ effects: setDraggedChip.of({ ...range, text }) });
  });
  // Fires on this element even after a redraw has detached it.
  chip.addEventListener("dragend", () => {
    if (draggedChipOf(view.state)) {
      view.dispatch({ effects: setDraggedChip.of(null) });
    }
  });
}
