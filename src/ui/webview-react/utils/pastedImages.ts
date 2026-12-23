import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import {
  MESSAGE_TYPES,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import {
  MAX_PASTED_IMAGE_BYTES,
  mimeTypeToImageExtension,
} from "@/types/messages";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { beginImageAttachment } from "@utils/pendingAttachments";
import { notifyUser } from "@utils/notifyUser";

/** One image taken from the clipboard, with the MIME type it was offered as. */
export interface ClipboardImage {
  blob: Blob;
  mimeType: string;
}

const IMAGE_MIME_PREFIX = "image/";
const READ_FAILED_MESSAGE = "Failed to read pasted image";
const TOO_LARGE_MESSAGE = "Pasted image exceeds the maximum allowed size";

/** The image items of a native paste event (Ctrl/Cmd+V). */
export function clipboardEventImages(event: ClipboardEvent): ClipboardImage[] {
  const items = event.clipboardData?.items;
  if (!items) return [];
  return Array.from(items).flatMap((item) => {
    if (!item.type.startsWith(IMAGE_MIME_PREFIX)) return [];
    const file = item.getAsFile();
    return file ? [{ blob: file, mimeType: item.type }] : [];
  });
}

/**
 * The images on the clipboard, read through the async Clipboard API, as a
 * context-menu Paste needs (there is no paste event to read them from). An
 * item offered in several image formats contributes one image, preferring a
 * format ctrlyoke can save.
 */
export async function readClipboardImages(): Promise<ClipboardImage[]> {
  if (!navigator.clipboard?.read) return [];
  const items = await navigator.clipboard.read();
  const images: ClipboardImage[] = [];
  for (const item of items) {
    const imageTypes = item.types.filter((type) =>
      type.startsWith(IMAGE_MIME_PREFIX)
    );
    const mimeType =
      imageTypes.find((type) => mimeTypeToImageExtension(type)) ??
      imageTypes[0];
    if (mimeType) images.push({ blob: await item.getType(mimeType), mimeType });
  }
  return images;
}

/** The images ctrlyoke can save; each unsupported one is reported to the user. */
function supportedClipboardImages(
  images: readonly ClipboardImage[]
): ClipboardImage[] {
  return images.filter((image) => {
    if (mimeTypeToImageExtension(image.mimeType)) return true;
    notifyUser(
      `Unsupported image type: ${image.mimeType}`,
      USER_FEEDBACK_SEVERITY.ERROR
    );
    return false;
  });
}

/**
 * Reads the image and sends it to the extension host as SAVE_PASTED_IMAGE
 * under `seq`; the host answers with PASTED_IMAGE_SAVED. `onError` runs
 * instead when the image cannot be read or is too large to send.
 */
function postPastedImage(
  seq: number,
  image: ClipboardImage,
  onError: (message: string) => void
): void {
  const reader = new FileReader();
  reader.onload = () => {
    const result = typeof reader.result === "string" ? reader.result : "";
    const base64 = result.slice(result.indexOf(",") + 1);
    if (!base64) {
      onError(READ_FAILED_MESSAGE);
      return;
    }
    // Approximate decoded size before shipping a large payload via postMessage.
    if (Math.floor((base64.length * 3) / 4) > MAX_PASTED_IMAGE_BYTES) {
      onError(TOO_LARGE_MESSAGE);
      return;
    }
    getVsCodeApi().postMessage({
      type: MESSAGE_TYPES.SAVE_PASTED_IMAGE,
      seq,
      dataBase64: base64,
      mimeType: image.mimeType,
    });
  };
  reader.onerror = () => onError(READ_FAILED_MESSAGE);
  reader.readAsDataURL(image.blob);
}

/**
 * Replaces the selection with a placeholder per image and saves each image
 * through the extension host. The view needs `createPendingAttachmentExtension`,
 * which swaps a placeholder for an `@` reference once its image is saved.
 */
export function pasteImagesAsReferences(
  view: EditorView,
  images: readonly ClipboardImage[],
  prepareInsertion?: (from: number, to: number) => void
): void {
  const supportedImages = supportedClipboardImages(images);
  if (supportedImages.length === 0) return;
  prepareInsertion?.(
    view.state.selection.main.from,
    view.state.selection.main.to
  );
  const placeholders = supportedImages
    .map((image) =>
      beginImageAttachment((seq, onError) =>
        postPastedImage(seq, image, onError)
      )
    )
    .join("");
  view.dispatch({
    ...view.state.replaceSelection(placeholders),
    userEvent: "input.paste",
    // Its own undo step, so undoing a quick delete restores the placeholder.
    annotations: isolateHistory.of("full"),
    scrollIntoView: true,
  });
}
