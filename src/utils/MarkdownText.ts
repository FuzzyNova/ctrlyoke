/**
 * Removes markdown's formatting marks from single lines. Dependency-free, so
 * the webview can import it.
 *
 * Regexes here avoid lookbehind: older iOS Safari rejects it at parse time,
 * which would break the whole dashboard bundle, not just this module.
 */
export const MARKDOWN_FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})/;
export const MARKDOWN_HORIZONTAL_RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const HEADING_MARKER = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
const BLOCKQUOTE_MARKER = /^\s*(?:>\s?)+/;
const LIST_MARKER = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/;

/** Keep the text of links, code, and emphasis; drop the marks and HTML tags. */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => alt || "image")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<(https?:\/\/[^>]+)>/gi, "$1")
    .replace(/<\/?[A-Za-z][^>]*>/g, "")
    .replace(/`+([^`]+?)`+/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?!\w)/g, "$1$2");
}

/** One line's text without its heading, quote, list, and inline marks. */
export function stripMarkdownLine(line: string): string {
  const heading = HEADING_MARKER.exec(line);
  return stripInlineMarkdown(
    heading
      ? heading[1]
      : line.replace(BLOCKQUOTE_MARKER, "").replace(LIST_MARKER, "")
  );
}
