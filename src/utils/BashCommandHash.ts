/**
 * Stable FNV-1a (64-bit) fingerprint of a string's UTF-16 code units: pure,
 * the same in Node and the browser, not a cryptographic hash.
 */
export function hashText(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    hash = BigInt.asUintN(
      64,
      (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n
    );
  }
  return hash.toString(16).padStart(16, "0");
}

/** Stable FNV-1a fingerprint of a command's UTF-16 code units. */
export function hashBashCommand(command: string): string {
  return hashText(command);
}
