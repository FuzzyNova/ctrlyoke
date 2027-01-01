/**
 * Where a line ends, for content already in memory. Apart from `TextLines`
 * only because that one reads files and the dashboard cannot bundle `fs`; the
 * reasons behind the pattern are documented there.
 */

/**
 * Matches a line break and nothing else: CRLF, a lone CR, or a lone LF. Never
 * U+2028/U+2029. Identical to `DefaultSplit` in `@codemirror/state`.
 */
export const LINE_BREAK_PATTERN = /\r\n?|\n/;

/**
 * Splits already-loaded content into lines. Content ending in a line break
 * yields a final empty line, exactly as `String.prototype.split` does;
 * `streamFileLines` drops that one instead, since a file's trailing newline is
 * a terminator rather than an empty last record.
 */
export function splitLines(content: string): string[] {
  return content.split(LINE_BREAK_PATTERN);
}
