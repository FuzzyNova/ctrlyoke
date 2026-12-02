export async function readClipboardText(): Promise<string> {
  if (navigator.clipboard?.readText) return navigator.clipboard.readText();
  throw new Error("Clipboard read is unavailable in this webview");
}

export async function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }

  const textArea = document.createElement("textarea");
  textArea.value = text;
  textArea.setAttribute("readonly", "");
  textArea.style.position = "fixed";
  textArea.style.left = "-9999px";
  document.body.appendChild(textArea);
  textArea.select();
  document.execCommand("copy");
  document.body.removeChild(textArea);
}

/**
 * Writes text that is still being produced (page loads for a paged run view)
 * to the clipboard. Call it synchronously inside the user gesture: browsers
 * (Safari on iOS especially, Chromium too) require transient user activation
 * for a clipboard write, and it expires during a multi-second wait. Where
 * `ClipboardItem` is available the write starts at once with a promise for the
 * content, which both engines accept. Elsewhere, or when that write is
 * refused, it awaits the text and falls back to `writeClipboardText` once.
 *
 * Resolves true when the text was written. An empty, null or rejected text
 * writes nothing and resolves false, as does a write that fails both ways.
 */
export async function writeClipboardTextDeferred(
  text: Promise<string | null | undefined>
): Promise<boolean> {
  // Observed here so a rejection is never left unhandled on any path below.
  const settled = text.then((value) => value);
  settled.catch(() => undefined);

  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      const blob = settled.then((value) => {
        if (!value) throw new Error("No text to copy");
        return new Blob([value], { type: "text/plain" });
      });
      blob.catch(() => undefined);
      await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": blob }),
      ]);
      return true;
    } catch {
      // Refused or unsupported: fall back to a plain write below.
    }
  }

  let value: string | null | undefined;
  try {
    value = await settled;
  } catch {
    return false;
  }
  if (!value) return false;
  try {
    await writeClipboardText(value);
    return true;
  } catch {
    return false;
  }
}

export function isEditableClipboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target.isContentEditable ||
    Boolean(target.closest("[contenteditable='true'], [contenteditable='']"))
  );
}
