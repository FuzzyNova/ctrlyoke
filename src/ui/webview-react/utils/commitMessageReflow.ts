/**
 * Commit bodies are conventionally hard-wrapped at about 72 columns. Shown
 * with `white-space: pre-wrap` in a pane narrower than that (a phone), every
 * line breaks twice: once where the pane wraps it and again at the author's
 * newline. This joins the lines of each prose paragraph so the pane alone
 * decides where lines break.
 *
 * Blank lines still separate paragraphs, and a line is kept on its own when
 * it starts a list item (`-`, `*`, `+`, `1.` or `1)`), is indented (code or
 * a nested list), or is a trailer such as `Refs: #12`, so structure the
 * author laid out survives.
 */
const KEEP_LINE_START = /^(\s|[-*+]\s|\d+[.)]\s|[A-Za-z][\w-]*:\s)/;

export function reflowCommitBody(body: string): string {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const previous = out.length > 0 ? out[out.length - 1] : undefined;
    const joinable =
      previous !== undefined &&
      previous.trim() !== "" &&
      line.trim() !== "" &&
      !KEEP_LINE_START.test(line) &&
      !/^\s/.test(previous);
    if (joinable) {
      out[out.length - 1] = `${previous.trimEnd()} ${line.trimStart()}`;
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}
