/** Drags that carry files or file references. */

import { findAtomicReferences } from "@utils/atomicReferences";

export const DRAG_DATA_TYPES = {
  /** References dragged from within the dashboard: a JSON array of strings. */
  FILE_REF: "application/vnd.ctrlyoke.file-ref",
  FILES: "Files",
  /** Every URI of a VS Code Explorer drag. */
  CODE_URI_LIST: "application/vnd.code.uri-list",
  /** Only the first URI of a VS Code drag; web links use it too. */
  URI_LIST: "text/uri-list",
} as const;

/** The `DataTransferItem.kind` of a dragged file. */
export const FILE_ITEM_KIND = "file";

const TEXT_DATA_TYPE = "text/plain";
const DRAG_EVENT_NAMES: ReadonlySet<string> = new Set([
  "dragend",
  "dragenter",
  "dragover",
  "dragleave",
  "drop",
]);
const EDITABLE_SELECTOR = '[contenteditable="true"], input[type="file"]';

/**
 * Whether an event is a drag that may carry files or references. CodeMirror
 * widgets must not ignore these, or a drop onto a chip skips the editor's drop
 * handler.
 */
export function isFileDragEvent(event: Event): boolean {
  if (!DRAG_EVENT_NAMES.has(event.type)) return false;
  const types = (event as DragEvent).dataTransfer?.types;
  return Object.values(DRAG_DATA_TYPES).some((type) => types?.includes(type));
}

/**
 * Fills a `dragstart` transfer with references: our own type for the prompt
 * editor, and plain text for every other drop target. The drag only copies
 * unless the source widens `effectAllowed` afterwards.
 */
export function writeFileRefDrag(
  transfer: DataTransfer,
  references: readonly string[]
): void {
  transfer.clearData();
  transfer.setData(DRAG_DATA_TYPES.FILE_REF, JSON.stringify(references));
  transfer.setData(TEXT_DATA_TYPE, references.join(" "));
  transfer.effectAllowed = "copy";
}

function isOneReference(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [chip] = findAtomicReferences(value);
  return chip?.from === 0 && chip.to === value.length;
}

/**
 * The references a drop carries, or null. Another web page can set our type
 * too, so every entry must be exactly one reference. Readable only in `drop`.
 */
export function readFileRefDrag(transfer: DataTransfer): string[] | null {
  if (!transfer.types.includes(DRAG_DATA_TYPES.FILE_REF)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(transfer.getData(DRAG_DATA_TYPES.FILE_REF));
  } catch {
    return null;
  }
  return Array.isArray(payload) &&
    payload.length > 0 &&
    payload.every(isOneReference)
    ? payload
    : null;
}

/**
 * Stops a file dropped outside every drop target from navigating the browser
 * dashboard away to that file. Editable content is left alone: CodeMirror
 * editors accept drops natively, without cancelling `dragover`.
 */
export function installFileDropGuard(): () => void {
  const guard = (event: DragEvent) => {
    const transfer = event.dataTransfer;
    if (event.defaultPrevented) return;
    if (!transfer?.types.includes(DRAG_DATA_TYPES.FILES)) return;
    const target = event.target;
    if (target instanceof Element && target.closest(EDITABLE_SELECTOR)) return;
    event.preventDefault();
    transfer.dropEffect = "none";
  };
  window.addEventListener("dragover", guard);
  window.addEventListener("drop", guard);
  return () => {
    window.removeEventListener("dragover", guard);
    window.removeEventListener("drop", guard);
  };
}
