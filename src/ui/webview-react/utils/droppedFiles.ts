import { isolateHistory } from "@codemirror/commands";
import { ChangeSet } from "@codemirror/state";
import { EditorView, type DOMEventHandlers } from "@codemirror/view";
import {
  MESSAGE_TYPES,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import { formatBytes } from "@root/utils/ByteFormat";
import { MAX_PASTED_IMAGE_BYTES } from "@/types/messages";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { findAtomicReferences } from "@utils/atomicReferences";
import {
  dragMoves,
  draggedChipOf,
  setDraggedChip,
  type DraggedChip,
} from "@utils/chipDrag";
import {
  DRAG_DATA_TYPES,
  FILE_ITEM_KIND,
  readFileRefDrag,
} from "@utils/fileDrag";
import { notifyUser } from "@utils/notifyUser";
import { beginFileAttachment } from "@utils/pendingAttachments";
import { readBlobAsBase64 } from "@utils/readBlobAsBase64";

interface DroppedFile {
  file: File;
  isFolder: boolean;
}

/** What a drop holds that becomes references. */
type DroppedItems = { uris: string[] } | { files: DroppedFile[] };

const HOST_URI_SCHEME = /^(file|vscode-remote):/i;

function parseUriList(list: string): string[] {
  return list
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

function uriListOf(transfer: DataTransfer, type: string): string[] {
  return transfer.types.includes(type)
    ? parseUriList(transfer.getData(type))
    : [];
}

/**
 * Sorts a drop into URIs or files, or null when it is neither. Must run inside
 * the drop handler: the browser empties `transfer` once that returns.
 */
export function readDroppedItems(transfer: DataTransfer): DroppedItems | null {
  const codeUris = uriListOf(transfer, DRAG_DATA_TYPES.CODE_URI_LIST);
  if (codeUris.length > 0) return { uris: codeUris };

  const files = Array.from(transfer.files);
  if (files.length > 0) {
    // `files` lists the file-kind items, in the same order.
    const items = Array.from(transfer.items).filter(
      (item) => item.kind === FILE_ITEM_KIND
    );
    return {
      files: files.map((file, index) => ({
        file,
        isFolder: items[index]?.webkitGetAsEntry?.()?.isDirectory === true,
      })),
    };
  }

  // Last, because it holds only the first URI of a multi-selection.
  const uris = uriListOf(transfer, DRAG_DATA_TYPES.URI_LIST).filter((uri) =>
    HOST_URI_SCHEME.test(uri)
  );
  return uris.length > 0 ? { uris } : null;
}

function attachUri(uri: string): string {
  return beginFileAttachment((seq) =>
    getVsCodeApi().postMessage({
      type: MESSAGE_TYPES.RESOLVE_DROPPED_URI,
      seq,
      uri,
    })
  );
}

function attachFile(file: File): string {
  return beginFileAttachment((seq, onError) =>
    readBlobAsBase64(
      file,
      (dataBase64) =>
        getVsCodeApi().postMessage({
          type: MESSAGE_TYPES.SAVE_DROPPED_FILE,
          seq,
          name: file.name,
          dataBase64,
        }),
      () => onError(`Could not read "${file.name}".`)
    )
  );
}

function warnRefused(reason: string, files: readonly DroppedFile[]): void {
  if (files.length === 0) return;
  const names = files.map(({ file }) => `"${file.name}"`).join(", ");
  notifyUser(`${reason}: ${names}.`, USER_FEEDBACK_SEVERITY.WARNING);
}

/** The files that can be uploaded; the others are reported, grouped by reason. */
function acceptedFiles(dropped: readonly DroppedFile[]): File[] {
  const folders = dropped.filter((entry) => entry.isFolder);
  const rest = dropped.filter((entry) => !entry.isFolder);
  const empty = rest.filter(({ file }) => file.size === 0);
  const tooLarge = rest.filter(
    ({ file }) => file.size > MAX_PASTED_IMAGE_BYTES
  );
  warnRefused("Folders can't be attached", folders);
  warnRefused("Empty files can't be attached", empty);
  warnRefused(
    `Files over ${formatBytes(MAX_PASTED_IMAGE_BYTES)} can't be attached`,
    tooLarge
  );
  return rest
    .map(({ file }) => file)
    .filter((file) => file.size > 0 && file.size <= MAX_PASTED_IMAGE_BYTES);
}

/** The drop point, moved out of any chip it falls inside. */
function dropPosition(view: EditorView, x: number, y: number): number {
  let position = view.posAtCoords({ x, y }, false);
  for (const source of view.state.facet(EditorView.atomicRanges)) {
    source(view).between(position, position, (from, to) => {
      if (from < position && position < to) {
        position = position - from < to - position ? from : to;
      }
    });
  }
  return position;
}

const SPACE = /^[ \t]/;

/**
 * Inserts dropped text as one undo step, apart from any word before it, and
 * leaves the caret after it. `moved` is deleted in the same step.
 */
function insertAtDrop(
  view: EditorView,
  position: number,
  text: string,
  moved?: DraggedChip
): void {
  const { state } = view;
  let removal = ChangeSet.empty(state.doc.length);
  if (moved) {
    const line = state.doc.lineAt(moved.from);
    const before = state.sliceDoc(line.from, moved.from);
    // Take one of the two spaces around the chip with it.
    const doubled =
      (before === "" || /[ \t]$/.test(before)) &&
      SPACE.test(state.sliceDoc(moved.to, moved.to + 1));
    removal = state.changes({
      from: moved.from,
      to: doubled ? moved.to + 1 : moved.to,
    });
  }
  const doc = removal.apply(state.doc);
  const at = removal.mapPos(position);
  const line = doc.lineAt(at);
  // An `@` right after other text is not read as a reference.
  const lead = /\S$/.test(doc.sliceString(line.from, at)) ? " " : "";
  // A reference brings its own trailing space, unless one is already there.
  const spaced = text.endsWith(" ") && SPACE.test(doc.sliceString(at, at + 1));
  const insert = lead + (spaced ? text.slice(0, -1) : text);
  const insertion = ChangeSet.of({ from: at, insert }, doc.length);
  // A move to where the chip already was.
  if (moved && insertion.apply(doc).eq(state.doc)) return;
  view.dispatch({
    changes: removal.compose(insertion),
    selection: { anchor: at + insert.length + (spaced ? 1 : 0) },
    effects: moved ? setDraggedChip.of(null) : [],
    userEvent: moved ? "move.drop" : "input.drop",
    // Its own undo step, apart from typing just before the drop.
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
  view.focus();
}

/** Inserts dragged references, moving the chip when it came from this editor. */
function dropReferences(
  view: EditorView,
  event: DragEvent,
  references: readonly string[]
): void {
  const position = dropPosition(view, event.clientX, event.clientY);
  const text = `${references.join(" ")} `;
  const chip = draggedChipOf(view.state);
  const isSource =
    chip !== null &&
    references.length === 1 &&
    references[0] === chip.text &&
    view.state.sliceDoc(chip.from, chip.to) === chip.text &&
    findAtomicReferences(view.state.doc.toString()).some(
      ({ from, to }) => from === chip.from && to === chip.to
    );
  if (!isSource) return insertAtDrop(view, position, text);
  // Onto itself or its own edges.
  if (position >= chip.from && position <= chip.to) return;
  insertAtDrop(view, position, text, dragMoves(event) ? chip : undefined);
}

/**
 * Inserts dragged references, or a placeholder for each dropped item which the
 * extension host then saves or resolves. Returns false when the drop holds
 * neither, so CodeMirror's default handles it. The view needs
 * `createPendingAttachmentExtension`.
 */
function dropAsReferences(view: EditorView, event: DragEvent): boolean {
  if (!event.dataTransfer) return false;
  const references = readFileRefDrag(event.dataTransfer);
  if (references) {
    dropReferences(view, event, references);
    return true;
  }
  const items = readDroppedItems(event.dataTransfer);
  if (!items) return false;
  const position = dropPosition(view, event.clientX, event.clientY);
  const placeholders = (
    "uris" in items
      ? items.uris.map(attachUri)
      : acceptedFiles(items.files).map(attachFile)
  ).join("");
  if (placeholders) insertAtDrop(view, position, placeholders);
  return true;
}

/**
 * The editor's file and reference drag and drop. A handler that returns true
 * cancels the browser's default, and CodeMirror's.
 */
export function createFileDropHandlers(
  isReadOnly: () => boolean
): Pick<DOMEventHandlers<unknown>, "dragover" | "drop"> {
  const locked = (view: EditorView) => isReadOnly() || view.state.readOnly;
  return {
    dragover: (event, view) => {
      const transfer = event.dataTransfer;
      if (!transfer) return false;
      if (locked(view)) {
        transfer.dropEffect = "none";
        return true;
      }
      // Only `types` can be read until the drop.
      if (transfer.types.includes(DRAG_DATA_TYPES.FILE_REF)) {
        const moving = draggedChipOf(view.state) !== null && dragMoves(event);
        transfer.dropEffect = moving ? "move" : "copy";
        return true;
      }
      if (
        !transfer.types.includes(DRAG_DATA_TYPES.FILES) &&
        !transfer.types.includes(DRAG_DATA_TYPES.CODE_URI_LIST)
      ) {
        return false;
      }
      transfer.dropEffect = "copy";
      return true;
    },
    // A locked editor claims every drop, so nothing is inserted.
    drop: (event, view) => locked(view) || dropAsReferences(view, event),
  };
}
