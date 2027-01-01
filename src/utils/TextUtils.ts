/** Remove a UTF-8 byte order mark represented as U+FEFF at the start of text. */
export function stripLeadingBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

/** Escape regex metacharacters so text can be matched literally. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Preview cap for a one-row-per-step listing (`ctrlyoke history steps`, the
 * MCP `workflow_status` tool), where every step's prompt is shown at once.
 */
export const STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS = 120;

/**
 * A prompt's first line, capped at `maxChars` (plus a trailing ellipsis) so
 * one long single-line prompt cannot dominate a step listing.
 */
export function promptFirstLinePreview(
  prompt: string,
  maxChars: number
): string {
  const firstLine = prompt.split(/\r?\n/, 1)[0] ?? "";
  return truncateText(firstLine, maxChars);
}

/** Cuts at `maxChars` without splitting a surrogate pair. No ellipsis. */
export function capAtCharBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const last = text.charCodeAt(maxChars - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars;
  return text.slice(0, end);
}

/** Truncate text to maxChars characters before adding an ellipsis. */
export function truncateText(text: string, maxChars: number): string {
  return text.length > maxChars
    ? `${text.slice(0, maxChars).trimEnd()}\u2026`
    : text;
}
