/** Stable FNV-1a fingerprint of a command's UTF-16 code units. */
export function hashBashCommand(command: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < command.length; i++) {
    hash = BigInt.asUintN(
      64,
      (hash ^ BigInt(command.charCodeAt(i))) * 0x100000001b3n
    );
  }
  return hash.toString(16).padStart(16, "0");
}
