/** Recognizing drags that carry files, without reading their data. */

export const DRAG_DATA_TYPES = {
  FILES: "Files",
  /** Every URI of a VS Code Explorer drag. */
  CODE_URI_LIST: "application/vnd.code.uri-list",
  /** Only the first URI of a VS Code drag; web links use it too. */
  URI_LIST: "text/uri-list",
} as const;

/** The `DataTransferItem.kind` of a dragged file. */
export const FILE_ITEM_KIND = "file";

const DRAG_EVENT_NAMES: ReadonlySet<string> = new Set([
  "dragenter",
  "dragover",
  "dragleave",
  "drop",
]);
const EDITABLE_SELECTOR = '[contenteditable="true"], input[type="file"]';

/**
 * Whether an event is a drag that may carry files. CodeMirror widgets must not
 * ignore these, or a drop onto a chip skips the editor's drop handler.
 */
export function isFileDragEvent(event: Event): boolean {
  if (!DRAG_EVENT_NAMES.has(event.type)) return false;
  const types = (event as DragEvent).dataTransfer?.types;
  return Object.values(DRAG_DATA_TYPES).some((type) => types?.includes(type));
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
