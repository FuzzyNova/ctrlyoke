/**
 * Reads a blob as base64 to send to the extension host. `onError` runs when
 * the blob cannot be read or holds nothing.
 */
export function readBlobAsBase64(
  blob: Blob,
  onRead: (base64: string) => void,
  onError: () => void
): void {
  const reader = new FileReader();
  reader.onload = () => {
    const result = typeof reader.result === "string" ? reader.result : "";
    const base64 = result.slice(result.indexOf(",") + 1);
    if (base64) onRead(base64);
    else onError();
  };
  reader.onerror = onError;
  reader.readAsDataURL(blob);
}
