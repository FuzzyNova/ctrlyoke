import { hashText } from "./HashText";

/** Stable FNV-1a fingerprint of a command's UTF-16 code units. */
export function hashBashCommand(command: string): string {
  return hashText(command);
}
